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
  Clock,
  Download,
  ExternalLink,
  FileSpreadsheet,
  HandCoins,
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
import { Button, useToast } from '../../design-system';
import { FinanceShell } from './FinanceShell';
import { FinResponsiveSheet } from './FinResponsiveSheet';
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

  // 3 Collapsible Sections
  const [sectionsOpen, setSectionsOpen] = useState({
    due: true,
    courier: true,
    advances: true,
  });

  // Collect Payment Sheet (reuses recordOrderPayment + payments_txn_locks)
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

  const totalDueOrderCount = useMemo(
    () => breakdown.customerGroups.reduce((sum, g) => sum + g.orderCount, 0),
    [breakdown.customerGroups]
  );

  const agingShares = useMemo(() => {
    const total = Math.max(
      0,
      breakdown.agingSummary.bucket0_7 +
        breakdown.agingSummary.bucket8_30 +
        breakdown.agingSummary.bucket31Plus
    );
    if (!(total > 0)) {
      return { p0_7: 0, p8_30: 0, p31: 0 };
    }
    return {
      p0_7: (breakdown.agingSummary.bucket0_7 / total) * 100,
      p8_30: (breakdown.agingSummary.bucket8_30 / total) * 100,
      p31: (breakdown.agingSummary.bucket31Plus / total) * 100,
    };
  }, [breakdown.agingSummary]);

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

  const toggleSection = (sec: keyof typeof sectionsOpen) => {
    setSectionsOpen((prev) => ({ ...prev, [sec]: !prev[sec] }));
  };

  const clearAllFilters = () => {
    setBrandFilter('ALL');
    setSearchQuery('');
    setStartDate('');
    setEndDate('');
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
  const hasFilters = Boolean(brandFilter !== 'ALL' || searchQuery.trim() || startDate || endDate);

  const getAgeBadgeStyle = (ageDays: number) => {
    if (ageDays >= 31) {
      return {
        label: `${formatCountDisplay(ageDays, numFmt)} দিন · ৩১+`,
        cls: 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]',
      };
    }
    if (ageDays >= 8) {
      return {
        label: `${formatCountDisplay(ageDays, numFmt)} দিন · ৮–৩০`,
        cls: 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-[var(--color-warning-text)]',
      };
    }
    return {
      label: `${formatCountDisplay(ageDays, numFmt)} দিন · ০–৭`,
      cls: 'bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]',
    };
  };

  return (
    <FinanceShell
      activeTab="fin_customer_due"
      onNavigate={onNavigate}
      loading={loading}
      onRefresh={() => void loadWorkspace(true)}
    >
      <div className="space-y-4">
        {errorMsg && (
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs font-semibold text-[var(--color-danger-text)] fin-enter">
            <AlertCircle size={14} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Filters & Exports Bar */}
        <div className="fin-glass-card rounded-2xl p-3 fin-enter">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                aria-label="ব্র্যান্ড অনুযায়ী ফিল্টার"
                className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
              >
                <option value="ALL">সব ব্র্যান্ড</option>
                {sellingSubBrands.map((sb) => (
                  <option key={sb.shortCode} value={sb.shortCode}>
                    {sb.name} ({sb.shortCode})
                  </option>
                ))}
              </select>

              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="গ্রাহক, ফোন, INV/PO..."
                  className="pl-7 pr-3 py-1.5 rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden w-44 sm:w-52"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  aria-label="শুরুর তারিখ"
                  className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                />
                <span className="text-xs text-[var(--color-text-muted)]">থেকে</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  aria-label="শেষ তারিখ"
                  className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                />
              </div>

              {hasFilters && (
                <Button variant="ghost" size="xs" onClick={clearAllFilters} className="fin-btn-motion">
                  ফিল্টার মুছুন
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
                className="fin-btn-motion whitespace-nowrap shrink-0"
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
                className="fin-btn-motion whitespace-nowrap shrink-0"
              >
                PDF
              </Button>
            </div>
          </div>
        </div>

        {/* Aging Stacked Bar Hero (০–৭, ৮–৩০, ৩১+ দিন + মোট সংখ্যা) */}
        {loading ? (
          <div className="fin-glass-hero rounded-2xl p-4 space-y-3">
            <div className="h-6 w-48 rounded fin-skeleton" />
            <div className="h-3.5 w-full rounded-full fin-skeleton" />
            <div className="grid grid-cols-3 gap-2.5">
              {Array.from({ length: 3 }).map((_, idx) => (
                <div key={idx} className="h-14 rounded-xl fin-skeleton" />
              ))}
            </div>
          </div>
        ) : (
          <section
            aria-label="বকেয়া এজিং স্ট্যাকড বার"
            className="fin-glass-hero rounded-2xl p-4 space-y-3.5 fin-enter fin-enter-d1"
          >
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[12px] font-semibold text-[var(--color-text-secondary)]">
                  মোট গ্রাহকের বাকি (শুধু পণ্যের মূল্য · ডেলিভারি বাদে)
                </div>
                <div className="mt-1 text-2xl sm:text-[28px] font-bold tracking-tight text-[var(--color-text-primary)] leading-tight">
                  <AnimatedMoney value={breakdown.totalCustomerDue} format={numFmt} />
                </div>
              </div>

              <div className="text-left sm:text-right tabular-nums text-[12px] text-[var(--color-text-secondary)]">
                <div className="font-semibold text-[var(--color-text-primary)]">
                  মোট {formatCountDisplay(breakdown.customerGroups.length, numFmt)} জন গ্রাহক ·{' '}
                  {formatCountDisplay(totalDueOrderCount, numFmt)}টি অর্ডার
                </div>
                <div className="text-[11px] text-[var(--color-text-muted)]">
                  বাইরের কুরিয়ার COD এতে অন্তর্ভুক্ত নয়
                </div>
              </div>
            </div>

            {/* Horizontal Stacked Aging Bar */}
            <div
              className="h-3.5 w-full rounded-full bg-dark-bg/85 overflow-hidden flex gap-0.5 p-0.5"
              role="img"
              aria-label={`বকেয়া বয়স বিভাজন: ০-৭ দিন ${fmt(breakdown.agingSummary.bucket0_7)}, ৮-৩০ দিন ${fmt(
                breakdown.agingSummary.bucket8_30
              )}, ৩১+ দিন ${fmt(breakdown.agingSummary.bucket31Plus)}`}
            >
              {agingShares.p0_7 > 0 && (
                <div
                  style={{ width: `${Math.max(2, agingShares.p0_7)}%` }}
                  title={`০–৭ দিন: ${fmt(breakdown.agingSummary.bucket0_7)}`}
                  className="h-full rounded-full bg-emerald-500 fin-bar-fill"
                />
              )}
              {agingShares.p8_30 > 0 && (
                <div
                  style={{ width: `${Math.max(2, agingShares.p8_30)}%` }}
                  title={`৮–৩০ দিন: ${fmt(breakdown.agingSummary.bucket8_30)}`}
                  className="h-full rounded-full bg-amber-500 fin-bar-fill"
                />
              )}
              {agingShares.p31 > 0 && (
                <div
                  style={{ width: `${Math.max(2, agingShares.p31)}%` }}
                  title={`৩১+ দিন: ${fmt(breakdown.agingSummary.bucket31Plus)}`}
                  className="h-full rounded-full bg-rose-500 fin-bar-fill"
                />
              )}
            </div>

            {/* 3 Aging Buckets */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 tabular-nums">
              <div className="fin-glass-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                  <div>
                    <div className="text-[11px] font-semibold text-[var(--color-text-secondary)]">
                      {formatDigits('0–7', numFmt)} দিন
                    </div>
                    <div className="text-[10px] text-[var(--color-text-muted)]">
                      {formatDigits(Math.round(agingShares.p0_7), numFmt)}% অংশ
                    </div>
                  </div>
                </div>
                <span className="text-[15px] font-bold text-[var(--color-success-text)]">
                  <AnimatedMoney value={breakdown.agingSummary.bucket0_7} format={numFmt} />
                </span>
              </div>

              <div className="fin-glass-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                  <div>
                    <div className="text-[11px] font-semibold text-[var(--color-text-secondary)]">
                      {formatDigits('8–30', numFmt)} দিন
                    </div>
                    <div className="text-[10px] text-[var(--color-text-muted)]">
                      {formatDigits(Math.round(agingShares.p8_30), numFmt)}% অংশ
                    </div>
                  </div>
                </div>
                <span className="text-[15px] font-bold text-gold-300">
                  <AnimatedMoney value={breakdown.agingSummary.bucket8_30} format={numFmt} />
                </span>
              </div>

              <div className="fin-glass-card rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 shrink-0" />
                  <div>
                    <div className="text-[11px] font-semibold text-[var(--color-text-secondary)]">
                      {formatDigits('31+', numFmt)} দিন
                    </div>
                    <div className="text-[10px] text-[var(--color-text-muted)]">
                      {formatDigits(Math.round(agingShares.p31), numFmt)}% অংশ
                    </div>
                  </div>
                </div>
                <span className="text-[15px] font-bold text-[var(--color-danger-text)]">
                  <AnimatedMoney value={breakdown.agingSummary.bucket31Plus} format={numFmt} />
                </span>
              </div>
            </div>
          </section>
        )}

        {/* Section 1 (Collapsible): গ্রাহকের কাছে পাওনা */}
        <section className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d2">
          <button
            type="button"
            onClick={() => toggleSection('due')}
            aria-expanded={sectionsOpen.due}
            className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/[0.04] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <UserCheck size={16} className="text-gold-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)] truncate">
                  গ্রাহকের কাছে পাওনা ({formatCountDisplay(breakdown.customerGroups.length, numFmt)})
                </h2>
                <p className="text-[11px] text-[var(--color-text-muted)] truncate">
                  গ্রাহক ও ব্র্যান্ড অনুযায়ী বাকি অর্ডার · ক্লিক করে অর্ডার ও পেমেন্ট দেখুন
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="text-[14px] font-bold tabular-nums text-[var(--color-text-primary)]">
                {fmt(breakdown.totalCustomerDue)}
              </span>
              {sectionsOpen.due ? (
                <ChevronUp size={16} className="text-[var(--color-text-muted)]" />
              ) : (
                <ChevronDown size={16} className="text-[var(--color-text-muted)]" />
              )}
            </div>
          </button>

          {sectionsOpen.due && (
            <div className="border-t border-[var(--color-border-subtle)] p-3 sm:p-4 space-y-3">
              {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <div key={idx} className="h-20 rounded-xl fin-skeleton" />
                  ))}
                </div>
              ) : pagedCustomerGroups.length === 0 ? (
                <div className="py-8 flex flex-col items-center justify-center text-center">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--color-success-bg)] border border-[var(--color-success-border)] flex items-center justify-center text-[var(--color-success-text)] mb-2.5">
                    <CheckCircle2 size={22} />
                  </div>
                  <h3 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                    কোনো গ্রাহকের বাকি নেই
                  </h3>
                  <p className="text-[12px] text-[var(--color-text-muted)] mt-1 max-w-sm">
                    বর্তমান ফিল্টারে কোনো বকেয়া অর্ডার পাওয়া যায়নি।
                  </p>
                  {hasFilters && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={clearAllFilters}
                      className="mt-3 fin-btn-motion"
                    >
                      ফিল্টার রিসেট করুন
                    </Button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 items-start">
                  {pagedCustomerGroups.map((group) => {
                    const isOpen = expandedGroups.has(group.groupKey);
                    const brandMeta = formatBrandBadgeMeta(
                      group.sellingBrand,
                      subBrands,
                      companySettings
                    );
                    const ageBadge = getAgeBadgeStyle(group.oldestAgeDays);
                    return (
                      <article
                        key={group.groupKey}
                        className="fin-glass-card fin-card-hover rounded-2xl overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => toggleGroup(group.groupKey)}
                          aria-expanded={isOpen}
                          className="w-full p-3.5 text-left flex items-start justify-between gap-2.5 cursor-pointer"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[14px] font-bold text-[var(--color-text-primary)] truncate">
                                {group.customerName}
                              </span>
                              <span className="text-[var(--color-text-muted)] text-[11px]" aria-hidden="true">
                                ·
                              </span>
                              <span className="text-[11px] font-bold text-gold-300">
                                {brandMeta.shortLabel}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-text-muted)] tabular-nums">
                              <span>{group.customerPhone || 'ফোন নেই'}</span>
                              <span aria-hidden="true">·</span>
                              <span>{formatCountDisplay(group.orderCount, numFmt)}টি অর্ডার</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">
                                {formatFinDateLabel(group.oldestDueDate, numFmt)}
                              </span>
                            </div>
                          </div>

                          <div className="text-right shrink-0 space-y-1">
                            <div className="text-[16px] font-bold tabular-nums text-[var(--color-text-primary)]">
                              {fmt(group.totalDue)}
                            </div>
                            <div className="flex items-center justify-end gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-bold tabular-nums ${ageBadge.cls}`}
                              >
                                <Clock size={10} />
                                {ageBadge.label}
                              </span>
                              {isOpen ? (
                                <ChevronUp size={14} className="text-[var(--color-text-muted)]" />
                              ) : (
                                <ChevronDown size={14} className="text-[var(--color-text-muted)]" />
                              )}
                            </div>
                          </div>
                        </button>

                        {isOpen && (
                          <div className="px-3.5 pb-3.5 pt-2 border-t border-[var(--color-border-subtle)] space-y-2 bg-dark-bg/45">
                            {group.orders.map((ordItem) => (
                              <div
                                key={ordItem.orderId}
                                className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-[var(--color-border-primary)] bg-dark-elevated/85 text-[12px]"
                              >
                                <div className="space-y-0.5 min-w-0">
                                  <button
                                    type="button"
                                    data-fin-compact="true"
                                    onClick={() => onOpenOrder?.(ordItem.orderId)}
                                    className="inline-flex items-center gap-1 py-0.5 font-mono font-bold text-[var(--color-text-primary)] hover:text-gold-400 cursor-pointer rounded"
                                  >
                                    <span>{ordItem.invoiceLabel}</span>
                                    {onOpenOrder && <ExternalLink size={10} />}
                                  </button>
                                  <div className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                                    {formatFinDateLabel(ordItem.orderDateIso, numFmt)} · পণ্য:{' '}
                                    {fmt(ordItem.productTotal)} · পরিশোধিত:{' '}
                                    {fmt(ordItem.amountPaid)}
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="tabular-nums font-bold text-[var(--color-danger-text)]">
                                    {fmt(ordItem.productDue)}
                                  </span>
                                  <Button
                                    variant="primary"
                                    size="xs"
                                    onClick={() => openCollectModal(ordItem)}
                                    leftIcon={<Banknote size={12} />}
                                    className="fin-btn-motion whitespace-nowrap"
                                  >
                                    টাকা নিন
                                  </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}

              {(breakdown.customerGroups.length > PAGE_SIZE || orderHasMore) && (
                <div className="pt-2 border-t border-[var(--color-border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-secondary)]">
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
                        className="fin-btn-motion"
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
                      className="fin-btn-motion"
                    >
                      আগের
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={duePage + 1 >= dueTotalPages}
                      onClick={() => setDuePage((p) => Math.min(dueTotalPages - 1, p + 1))}
                      rightIcon={<ChevronRight size={12} />}
                      className="fin-btn-motion"
                    >
                      পরের
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Section 2 (Collapsible): কুরিয়ারের কাছে থাকা COD */}
        <section className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d2">
          <div className="px-4 py-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => toggleSection('courier')}
              aria-expanded={sectionsOpen.courier}
              className="flex-1 flex items-center gap-2.5 text-left min-w-0 cursor-pointer"
            >
              <Truck size={16} className="text-gold-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)] truncate">
                  কুরিয়ারের কাছে থাকা COD · {fmt(breakdown.totalCourierCodInTransit)}
                </h2>
                <p className="text-[11px] text-[var(--color-text-muted)] truncate">
                  বাইরের কুরিয়ারের কাছে অনিষ্পত্তিকৃত COD টাকা
                </p>
              </div>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="outline"
                size="xs"
                onClick={() => onNavigate('fin_courier')}
                rightIcon={<ArrowRight size={12} />}
                className="fin-btn-motion hidden sm:inline-flex whitespace-nowrap"
              >
                কুরিয়ার সেটেলমেন্ট
              </Button>
              <button
                type="button"
                onClick={() => toggleSection('courier')}
                aria-label={sectionsOpen.courier ? 'সংকোচন করুন' : 'বিস্তারিত দেখুন'}
                className="p-1.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
              >
                {sectionsOpen.courier ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
          </div>

          {sectionsOpen.courier && (
            <div className="border-t border-[var(--color-border-subtle)] p-3.5 space-y-3">
              {breakdown.courierSummaries.length === 0 ? (
                <div className="text-[12px] text-[var(--color-text-muted)] py-3 text-center">
                  বাইরের কোনো কুরিয়ারের কাছে অনিষ্পত্তিকৃত COD টাকা নেই।
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {breakdown.courierSummaries.map((cs) => (
                    <div
                      key={cs.courierId}
                      className="fin-glass-card fin-card-hover rounded-xl p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[14px] font-bold text-[var(--color-text-primary)]">
                          {cs.courierName}
                        </span>
                        <span className="text-[11px] font-semibold text-gold-300 tabular-nums">
                          {formatCountDisplay(cs.orderCount, numFmt)}টি অর্ডার
                        </span>
                      </div>
                      <div className="text-[18px] font-bold tabular-nums text-[var(--color-text-primary)]">
                        {fmt(cs.totalCodInTransit)}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                        চলমান: {formatCountDisplay(cs.withCourierCount, numFmt)} · অপেক্ষমান:{' '}
                        {formatCountDisplay(cs.deliveredAwaitingCount, numFmt)} · বিতর্কিত:{' '}
                        {formatCountDisplay(cs.disputedCount, numFmt)} · পুরনো:{' '}
                        {formatCountDisplay(cs.oldestAgeDays, numFmt)} দিন
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="sm:hidden flex justify-end">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => onNavigate('fin_courier')}
                  rightIcon={<ArrowRight size={12} />}
                  className="fin-btn-motion"
                >
                  কুরিয়ার সেটেলমেন্টে যান
                </Button>
              </div>
            </div>
          )}
        </section>

        {/* Section 3 (Collapsible): গ্রাহকের অগ্রিম (অগ্রিম মিলছে ✓ / অমিল ৳X) */}
        <section className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d3">
          <button
            type="button"
            onClick={() => toggleSection('advances')}
            aria-expanded={sectionsOpen.advances}
            className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-white/[0.04] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <HandCoins size={16} className="text-gold-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)] truncate">
                  গ্রাহকের অগ্রিম ({formatCountDisplay(breakdown.advancesRows.length, numFmt)})
                </h2>
                <p className="text-[11px] text-[var(--color-text-muted)] truncate">
                  সক্রিয় প্রি-অর্ডারে জমা থাকা অগ্রিম ও লেজার হিসাবের মিল
                </p>
              </div>
            </div>

            <div
              className="flex flex-wrap items-center gap-2 tabular-nums shrink-0"
              title={`প্রি-অর্ডার অগ্রিম: ${fmt(breakdown.operationalAdvancesTotal)} · লেজার: ${fmt(
                breakdown.coa2100Balance
              )}`}
            >
              <span className="text-[14px] font-bold text-[var(--color-text-primary)]">
                {fmt(breakdown.operationalAdvancesTotal)}
              </span>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-bold ${
                  advancesMatch
                    ? 'bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]'
                    : 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-gold-300'
                }`}
              >
                {advancesMatch
                  ? 'অগ্রিম মিলছে ✓'
                  : `অমিল ${fmt(Math.abs(breakdown.advancesVariance))}`}
              </span>
              {sectionsOpen.advances ? (
                <ChevronUp size={16} className="text-[var(--color-text-muted)]" />
              ) : (
                <ChevronDown size={16} className="text-[var(--color-text-muted)]" />
              )}
            </div>
          </button>

          {sectionsOpen.advances && (
            <div className="border-t border-[var(--color-border-subtle)] p-3.5 space-y-3">
              {pagedAdvancesRows.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-[var(--color-text-muted)]">
                  এই ফিল্টারে কোনো সক্রিয় প্রি-অর্ডার অগ্রিম নেই।
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                  {pagedAdvancesRows.map((row) => {
                    const bMeta = formatBrandBadgeMeta(
                      row.sellingBrand,
                      subBrands,
                      companySettings
                    );
                    return (
                      <div
                        key={row.id}
                        className="fin-glass-card rounded-xl p-3 space-y-1.5 text-[12px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-mono font-bold text-[var(--color-text-primary)] truncate">
                              {row.linkedNumber}
                            </span>
                            <span className="text-[var(--color-text-muted)] text-[10px]" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-[11px] font-bold text-gold-300 shrink-0">
                              {bMeta.shortLabel}
                            </span>
                          </div>
                          <span className="tabular-nums text-[14px] font-bold text-[var(--color-text-primary)] shrink-0">
                            {fmt(row.amount)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-[var(--color-text-secondary)]">
                          <span className="truncate font-medium">{row.customerName}</span>
                          <span className="text-[11px] text-[var(--color-info-text)] font-semibold shrink-0">
                            {row.status}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)] tabular-nums">
                          <span>{row.customerPhone || 'ফোন নেই'}</span>
                          <span className="font-mono">{formatFinDateLabel(row.date, numFmt)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {(breakdown.advancesRows.length > PAGE_SIZE || preOrderHasMore) && (
                <div className="pt-2 border-t border-[var(--color-border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-secondary)]">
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
                        className="fin-btn-motion"
                      >
                        আরো লোড (+{formatCountDisplay(PAGE_SIZE, numFmt)})
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={advPage <= 0}
                      onClick={() => setAdvPage((p) => Math.max(0, p - 1))}
                      leftIcon={<ChevronLeft size={12} />}
                      className="fin-btn-motion"
                    >
                      আগের
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={advPage + 1 >= advTotalPages}
                      onClick={() => setAdvPage((p) => Math.min(advTotalPages - 1, p + 1))}
                      rightIcon={<ChevronRight size={12} />}
                      className="fin-btn-motion"
                    >
                      পরের
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Collect Payment Sheet (with payments_txn_locks TrxID check) */}
        <FinResponsiveSheet
          isOpen={Boolean(collectTarget)}
          onClose={() => !collectSubmitting && setCollectTarget(null)}
          disableClose={collectSubmitting}
          title={`বাকি আদায় · ${collectTarget?.invoiceLabel || ''}`}
          subtitle={
            collectTarget
              ? `${collectTarget.order.customerName} · পণ্যের বাকি ${fmt(collectTarget.productDue)}`
              : undefined
          }
          size="md"
        >
          <div className="space-y-3.5 text-xs">
            {collectError && (
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] flex items-center gap-2">
                <AlertTriangle size={13} className="shrink-0" />
                <span>{collectError}</span>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                আদায়ের পরিমাণ
              </label>
              <NumberInput value={collectAmount} format={numFmt} onChange={setCollectAmount} />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                পেমেন্ট মাধ্যম
              </label>
              <select
                value={collectMethod}
                onChange={(e) => setCollectMethod(e.target.value)}
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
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
              <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                ট্রানজ্যাকশন আইডি / রেফারেন্স{' '}
                {NON_CASH_METHODS.has(collectMethod) ? '(বাধ্যতামূলক · ডুপ্লিকেট সুরক্ষিত)' : '(ঐচ্ছিক)'}
              </label>
              <input
                type="text"
                value={collectRefNo}
                onChange={(e) => setCollectRefNo(e.target.value)}
                placeholder={NON_CASH_METHODS.has(collectMethod) ? 'যেমন: TRX998811' : 'ঐচ্ছিক রসিদ নং'}
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
              />
            </div>

            <div className="p-2.5 rounded-xl bg-dark-bg/60 border border-[var(--color-border-primary)] text-[11px] text-[var(--color-text-secondary)] flex items-center gap-1.5">
              <ShieldCheck size={13} className="text-[var(--color-success-text)] shrink-0" />
              <span>
                অর্ডার পেমেন্ট, ইনভয়েস এবং লেজার একসাথে নিরাপদে আপডেট হবে।
              </span>
            </div>

            <div className="pt-3 flex justify-end gap-2 border-t border-[var(--color-border-subtle)]">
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
        </FinResponsiveSheet>
      </div>
    </FinanceShell>
  );
};

export default FinanceCustomerDueView;
