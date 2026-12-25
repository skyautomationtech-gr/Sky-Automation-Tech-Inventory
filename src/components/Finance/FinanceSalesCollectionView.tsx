import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  ShoppingBag,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type { DocumentSnapshot } from 'firebase/firestore';
import type {
  FinAccount,
  FinDailySummaryDoc,
  FinGlobalSummaryDoc,
  FinLedgerEntry,
  FinSettings,
  Order,
} from '../../types';
import {
  getDefaultFinSettings,
  getFinAccounts,
  getFinSettings,
} from '../../finance/finDb';
import {
  computeSalesCollectionAnalyticsFromLedger,
  computeSalesKpisFromSummaryDocs,
  exportFinanceTableToExcel,
  exportFinanceTableToPdf,
  fetchSalesCollectionPage,
  resolveSalesDatePresetRange,
  type SalesDatePreset,
} from '../../finance/salesAnalytics';
import type { FinanceTabCommonProps } from '../../finance/tabRegistry';
import { formatBDTAmount, formatDigits, formatFinDateLabel, roundMoney2 } from '../../finance/format';
import { formatBrandBadgeMeta, getSellingSubBrands } from '../../utils/subBrands';
import { Button, useToast } from '../../design-system';
import { FinanceShell } from './FinanceShell';
import { AnimatedMoney, formatCountDisplay } from './finUiKit';

const PAGE_SIZE = 30;

const ORDER_STATUS_BN: Record<string, string> = {
  Delivered: 'ডেলিভার্ড',
  Confirmed: 'নিশ্চিত',
  Processing: 'প্রক্রিয়াধীন',
  Pending: 'অপেক্ষমান',
  Shipped: 'পাঠানো হয়েছে',
  Cancelled: 'বাতিল',
  Returned: 'ফেরত',
};

const DATE_PRESETS: Array<[SalesDatePreset, string]> = [
  ['today', 'আজ'],
  ['this_week', 'এই সপ্তাহ'],
  ['this_month', 'এই মাস'],
  ['last_month', 'গত মাস'],
  ['custom', 'কাস্টম'],
];

export const FinanceSalesCollectionView: React.FC<FinanceTabCommonProps> = ({
  subBrands,
  companySettings,
  onNavigate,
  onOpenOrder,
}) => {
  const { showToast } = useToast();

  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [datePreset, setDatePreset] = useState<SalesDatePreset>('this_week');
  const [startDate, setStartDate] = useState(() => resolveSalesDatePresetRange('this_week').startIso);
  const [endDate, setEndDate] = useState(() => resolveSalesDatePresetRange('this_week').endIso);
  const [brandFilter, setBrandFilter] = useState<string>('ALL');
  const [ledgerLoading, setLedgerLoading] = useState(true);
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<FinLedgerEntry[]>([]);
  const [reversedIds, setReversedIds] = useState<Set<string>>(() => new Set());
  const [ordersById, setOrdersById] = useState<Map<string, Order>>(() => new Map());
  const [dailySummaries, setDailySummaries] = useState<FinDailySummaryDoc[]>([]);
  const [globalSummary, setGlobalSummary] = useState<FinGlobalSummaryDoc | null>(null);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);
  const [ledgerLastDoc, setLedgerLastDoc] = useState<DocumentSnapshot | null>(null);
  const [ordersPage, setOrdersPage] = useState(0);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [hoveredDayIdx, setHoveredDayIdx] = useState<number | null>(null);

  const loadSalesLedger = useCallback(
    async (forceRefresh = false) => {
      setLedgerLoading(true);
      setLedgerError(null);
      try {
        const [loadedSettings, loadedAccounts, fetched] = await Promise.all([
          getFinSettings({ forceRefresh }),
          getFinAccounts({ forceRefresh }),
          fetchSalesCollectionPage({
            startDate: startDate || undefined,
            endDate: endDate || undefined,
            brandFilter,
            pageSize: PAGE_SIZE,
            cursor: null,
            includeSummary: true,
            forceRefresh,
          }),
        ]);
        setSettings(loadedSettings);
        setAccounts(loadedAccounts);
        setLedgerEntries(fetched.entries);
        setReversedIds(fetched.reversedIds);
        setOrdersById(fetched.ordersById);
        setDailySummaries(fetched.dailySummaries);
        setGlobalSummary(fetched.globalSummary);
        setLedgerHasMore(fetched.hasMore);
        setLedgerLastDoc(fetched.lastDoc);
      } catch (err: any) {
        const msg = err?.message || 'বিক্রি ও আদায়ের তথ্য লোড করা যায়নি।';
        setLedgerError(msg);
        showToast(msg, 'error');
      } finally {
        setLedgerLoading(false);
      }
    },
    [startDate, endDate, brandFilter, showToast]
  );

  const handleLoadMoreSales = async () => {
    if (!ledgerHasMore || !ledgerLastDoc || loadingMoreOrders) return;
    setLoadingMoreOrders(true);
    try {
      const next = await fetchSalesCollectionPage({
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        brandFilter,
        pageSize: PAGE_SIZE,
        cursor: ledgerLastDoc,
        includeSummary: false,
      });
      setLedgerEntries((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...next.entries.filter((e) => !seen.has(e.id))];
      });
      setOrdersById((prev) => {
        const merged = new Map(prev);
        next.ordersById.forEach((v, k) => merged.set(k, v));
        return merged;
      });
      setLedgerHasMore(next.hasMore);
      setLedgerLastDoc(next.lastDoc);
    } catch (err: any) {
      showToast(err?.message || 'আরো বিক্রির তথ্য লোড করা যায়নি।', 'error');
    } finally {
      setLoadingMoreOrders(false);
    }
  };

  useEffect(() => {
    void loadSalesLedger(false);
  }, [loadSalesLedger]);

  const numFmt = settings.numberFormat;
  const fmt = useCallback((amt: number) => formatBDTAmount(amt, numFmt), [numFmt]);
  const sellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { companySettings }),
    [subBrands, companySettings]
  );

  const handlePresetChange = (preset: SalesDatePreset) => {
    setDatePreset(preset);
    if (preset !== 'custom') {
      const range = resolveSalesDatePresetRange(preset);
      setStartDate(range.startIso);
      setEndDate(range.endIso);
    }
    setOrdersPage(0);
    setHoveredDayIdx(null);
  };

  const handleResetFilters = () => {
    const range = resolveSalesDatePresetRange('this_month');
    setDatePreset('this_month');
    setStartDate(range.startIso);
    setEndDate(range.endIso);
    setBrandFilter('ALL');
    setOrdersPage(0);
  };

  const analytics = useMemo(() => {
    const ledgerComputed = computeSalesCollectionAnalyticsFromLedger({
      entries: ledgerEntries,
      reversedIds,
      ordersById,
      accounts,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      brandFilter,
    });
    const useGlobal = !startDate || !endDate;
    const summaryBased = computeSalesKpisFromSummaryDocs({
      dailyDocs: dailySummaries,
      globalDoc: globalSummary,
      accounts,
      brandFilter,
      useGlobal,
    });
    if (summaryBased.kpis) {
      return {
        kpis: summaryBased.kpis,
        dailySeries:
          summaryBased.dailySeries.length > 0 ? summaryBased.dailySeries : ledgerComputed.dailySeries,
        orderRows: ledgerComputed.orderRows,
      };
    }
    return ledgerComputed;
  }, [
    ledgerEntries,
    reversedIds,
    ordersById,
    accounts,
    startDate,
    endDate,
    brandFilter,
    dailySummaries,
    globalSummary,
  ]);

  const totalDueNet = useMemo(
    () => roundMoney2(analytics.kpis.dueCreatedNet + analytics.kpis.courierDueNet),
    [analytics.kpis.dueCreatedNet, analytics.kpis.courierDueNet]
  );

  const grossMarginPct = useMemo(() => {
    if (!(analytics.kpis.productSalesRevenue > 0)) return 0;
    return Math.round((analytics.kpis.grossProfit / analytics.kpis.productSalesRevenue) * 100);
  }, [analytics.kpis.grossProfit, analytics.kpis.productSalesRevenue]);

  const ordersTotalPages = Math.max(1, Math.ceil(analytics.orderRows.length / PAGE_SIZE));
  const pagedOrderRows = useMemo(() => {
    const idx = Math.min(ordersPage, ordersTotalPages - 1);
    return analytics.orderRows.slice(idx * PAGE_SIZE, (idx + 1) * PAGE_SIZE);
  }, [analytics.orderRows, ordersPage, ordersTotalPages]);

  const maxAccountCollected = useMemo(() => {
    return accounts.reduce((m, acc) => Math.max(m, analytics.kpis.collectedByAccount[acc.id] || 0), 0);
  }, [accounts, analytics.kpis.collectedByAccount]);

  const sortedAccounts = useMemo(() => {
    return [...accounts].sort((a, b) => {
      const av = analytics.kpis.collectedByAccount[a.id] || 0;
      const bv = analytics.kpis.collectedByAccount[b.id] || 0;
      return bv - av;
    });
  }, [accounts, analytics.kpis.collectedByAccount]);

  const chartSeries = useMemo(() => {
    const slice = analytics.dailySeries.slice(-14);
    const maxVal = slice.reduce((m, pt) => Math.max(m, pt.salesRevenue, pt.collected), 1);
    const hasActivity = slice.some((pt) => pt.salesRevenue > 0 || pt.collected > 0);
    return { slice, maxVal, hasActivity };
  }, [analytics.dailySeries]);

  const svgAreaPoints = useMemo(() => {
    const { slice, maxVal } = chartSeries;
    if (slice.length === 0) return { salesPath: '', salesArea: '', collPath: '' };
    const w = 560;
    const h = 132;
    const padX = 18;
    const padY = 10;
    const innerW = w - padX * 2;
    const innerH = h - padY * 2;
    const stepX = slice.length > 1 ? innerW / (slice.length - 1) : 0;

    const ptsSales = slice.map((pt, i) => {
      const x = slice.length === 1 ? w / 2 : padX + i * stepX;
      const y = padY + innerH - (pt.salesRevenue / maxVal) * innerH;
      return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
    });

    const ptsColl = slice.map((pt, i) => {
      const x = slice.length === 1 ? w / 2 : padX + i * stepX;
      const y = padY + innerH - (pt.collected / maxVal) * innerH;
      return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
    });

    const toLine = (pts: ReadonlyArray<readonly [number, number]>) =>
      pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');

    const salesPath = toLine(ptsSales);
    const collPath = toLine(ptsColl);
    const baseY = h - padY;
    const salesArea =
      ptsSales.length > 0
        ? `${salesPath} L${ptsSales[ptsSales.length - 1][0]},${baseY} L${ptsSales[0][0]},${baseY} Z`
        : '';

    return { salesPath, salesArea, collPath, ptsSales, ptsColl };
  }, [chartSeries]);

  const activeChartPoint =
    hoveredDayIdx !== null && chartSeries.slice[hoveredDayIdx]
      ? chartSeries.slice[hoveredDayIdx]
      : chartSeries.slice[chartSeries.slice.length - 1] || null;

  const handleExport = async (kind: 'excel' | 'pdf') => {
    if (exporting) return;
    setExporting(kind);
    try {
      const columns = [
        { key: 'date', header: 'তারিখ', width: 13 },
        { key: 'invoice', header: 'ইনভয়েস', width: 16 },
        { key: 'brand', header: 'ব্র্যান্ড', width: 10 },
        { key: 'customer', header: 'গ্রাহক', width: 22 },
        { key: 'revenue', header: 'আয়', numeric: true, width: 14 },
        { key: 'cogs', header: 'COGS', numeric: true, width: 14 },
        { key: 'grossProfit', header: 'মোট লাভ', numeric: true, width: 14 },
        { key: 'paid', header: 'পরিশোধিত', numeric: true, width: 14 },
        { key: 'due', header: 'বাকি', numeric: true, width: 14 },
        { key: 'status', header: 'অবস্থা', width: 14 },
      ];
      const rows = analytics.orderRows.map((r) => ({
        date: r.date,
        invoice: r.invoiceLabel,
        brand: r.sellingBrand,
        customer: r.customerName,
        revenue: r.revenue,
        cogs: r.cogs,
        grossProfit: r.grossProfit,
        paid: r.paid,
        due: r.due,
        status: ORDER_STATUS_BN[r.status] || r.status,
        __negativeFlag: r.isBelowCost,
      }));
      const filterSummary = `${startDate || 'সব'} থেকে ${endDate || 'আজ'} · ব্র্যান্ড: ${
        brandFilter === 'ALL' ? 'সব' : brandFilter
      }`;
      if (kind === 'excel') {
        await exportFinanceTableToExcel({
          title: 'বিক্রি ও আদায় রিপোর্ট',
          filename: `sales_collection_${brandFilter.toLowerCase()}`,
          brandCode: brandFilter,
          filterSummary,
          columns,
          rows,
          subBrands,
          companySettings,
        });
      } else {
        await exportFinanceTableToPdf({
          title: 'বিক্রি ও আদায় রিপোর্ট',
          filename: `sales_collection_${brandFilter.toLowerCase()}`,
          brandCode: brandFilter,
          filterSummary,
          columns,
          rows,
          kpis: [
            { label: 'পণ্য বিক্রি', value: fmt(analytics.kpis.productSalesRevenue) },
            { label: 'পণ্যের খরচ (COGS)', value: fmt(analytics.kpis.cogs) },
            { label: 'মোট লাভ', value: fmt(analytics.kpis.grossProfit) },
            { label: 'মোট আদায়', value: fmt(analytics.kpis.totalCollected) },
          ],
          numberFormat: numFmt,
          subBrands,
          companySettings,
        });
      }
      showToast(`বিক্রি ও আদায় ${kind.toUpperCase()} এক্সপোর্ট হয়েছে।`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'এক্সপোর্ট করা যায়নি।', 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <FinanceShell
      activeTab="fin_sales"
      onNavigate={onNavigate}
      loading={ledgerLoading}
      onRefresh={() => void loadSalesLedger(true)}
    >
      <div className="space-y-4">
        {ledgerError && (
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-rose-50/90 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 fin-enter">
            <AlertCircle size={14} className="shrink-0" />
            <span>{ledgerError}</span>
          </div>
        )}

        {/* Filter Bar: Segmented Date Chips + Brand Filter + Exports */}
        <div className="fin-glass-card rounded-2xl p-2.5 sm:p-3 fin-enter">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100/85 dark:bg-slate-900/75 border border-slate-200/70 dark:border-slate-800/80">
                {DATE_PRESETS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handlePresetChange(key)}
                    title={key === 'this_week' ? 'শনিবার থেকে শুক্রবার (Asia/Dhaka)' : undefined}
                    className={`fin-btn-motion px-2.5 py-1.5 rounded-lg text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                      datePreset === key
                        ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {datePreset === 'custom' && (
                <div className="flex flex-wrap items-center gap-1.5 sm:ml-1">
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      setOrdersPage(0);
                    }}
                    aria-label="শুরুর তারিখ"
                    className="rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-white/90 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                  />
                  <span className="text-xs text-slate-500">থেকে</span>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      setOrdersPage(0);
                    }}
                    aria-label="শেষ তারিখ"
                    className="rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-white/90 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={brandFilter}
                onChange={(e) => {
                  setBrandFilter(e.target.value);
                  setOrdersPage(0);
                }}
                aria-label="ব্র্যান্ড অনুযায়ী ফিল্টার"
                className="rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-white/90 dark:bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-900 dark:text-white"
              >
                <option value="ALL">সব ব্র্যান্ড</option>
                {sellingSubBrands.map((sb) => (
                  <option key={sb.shortCode} value={sb.shortCode}>
                    {sb.name} ({sb.shortCode})
                  </option>
                ))}
              </select>

              <Button
                variant="outline"
                size="xs"
                disabled={exporting !== null || ledgerLoading}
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
                disabled={exporting !== null || ledgerLoading}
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

        {/* Horizontal Flow-Strip: বিক্রি → পণ্যের খরচ → মোট লাভ → আদায় → বাকি */}
        {ledgerLoading ? (
          <div className="fin-glass-hero rounded-2xl p-4 space-y-3">
            <div className="h-4 w-44 rounded fin-skeleton" />
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              {Array.from({ length: 5 }).map((_, idx) => (
                <div key={idx} className="h-20 rounded-xl fin-skeleton" />
              ))}
            </div>
          </div>
        ) : (
          <section
            aria-label="বিক্রি থেকে আদায় প্রবাহ"
            className="fin-glass-hero rounded-2xl p-3.5 sm:p-4 space-y-3 fin-enter fin-enter-d1"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-800 dark:text-slate-100">
                <TrendingUp size={15} className="text-[#D4AF37] shrink-0" />
                <span>বিক্রি থেকে আদায় প্রবাহ</span>
              </div>

              {/* Delivery Margin & Held as separate compact chips */}
              <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums">
                <div
                  title="ডেলিভারি মার্জিন ও ধরে রাখা ডেলিভারি চার্জ"
                  className="inline-flex items-center gap-2 px-2.5 py-1 rounded-xl bg-white/75 dark:bg-slate-900/75 border border-slate-200/80 dark:border-slate-700/75 text-slate-700 dark:text-slate-200"
                >
                  <span className="text-slate-500 dark:text-slate-400">ডেলিভারি মার্জিন:</span>
                  <span className="font-bold text-slate-900 dark:text-white">
                    <AnimatedMoney value={analytics.kpis.deliveryMarginAndIncome} format={numFmt} />
                  </span>
                </div>
                <div
                  title="ধরে রাখা ডেলিভারি চার্জ"
                  className="inline-flex items-center gap-2 px-2.5 py-1 rounded-xl bg-white/75 dark:bg-slate-900/75 border border-slate-200/80 dark:border-slate-700/75 text-slate-700 dark:text-slate-200"
                >
                  <span className="text-slate-500 dark:text-slate-400">ধরে রাখা চার্জ:</span>
                  <span className="font-bold text-amber-700 dark:text-[#E2C255]">
                    {fmt(analytics.kpis.deliveryHeldNet)}
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:flex lg:items-stretch gap-2">
              {/* Step 1: বিক্রি */}
              <div className="fin-glass-card fin-card-hover rounded-xl p-3 lg:flex-1 min-w-0">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  ১. বিক্রি
                </div>
                <div className="mt-1 text-lg sm:text-[19px] font-bold text-slate-900 dark:text-white leading-tight truncate">
                  <AnimatedMoney value={analytics.kpis.productSalesRevenue} format={numFmt} />
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {formatCountDisplay(analytics.kpis.recognizedOrderCount, numFmt)}টি অর্ডার
                </div>
              </div>

              <div className="hidden lg:flex items-center justify-center text-slate-400 dark:text-slate-500 shrink-0 px-0.5">
                <ArrowRight size={15} />
              </div>

              {/* Step 2: পণ্যের খরচ */}
              <div className="fin-glass-card fin-card-hover rounded-xl p-3 lg:flex-1 min-w-0">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  ২. পণ্যের খরচ
                </div>
                <div className="mt-1 text-lg sm:text-[19px] font-bold text-slate-900 dark:text-white leading-tight truncate">
                  <AnimatedMoney value={analytics.kpis.cogs} format={numFmt} />
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  COGS ব্যয়
                </div>
              </div>

              <div className="hidden lg:flex items-center justify-center text-slate-400 dark:text-slate-500 shrink-0 px-0.5">
                <ArrowRight size={15} />
              </div>

              {/* Step 3: মোট লাভ */}
              <div className="fin-glass-card fin-card-hover rounded-xl p-3 lg:flex-1 min-w-0">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  ৩. মোট লাভ
                </div>
                <div
                  className={`mt-1 text-lg sm:text-[19px] font-bold leading-tight truncate ${
                    analytics.kpis.grossProfit >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  <AnimatedMoney value={analytics.kpis.grossProfit} format={numFmt} />
                </div>
                <div className="mt-1 text-[11px] tabular-nums flex items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400">
                    মার্জিন {formatDigits(grossMarginPct, numFmt)}%
                  </span>
                  {analytics.kpis.belowCostCount > 0 && (
                    <span className="font-semibold text-rose-600 dark:text-rose-400">
                      · {formatCountDisplay(analytics.kpis.belowCostCount, numFmt)}টি লোকসানি
                    </span>
                  )}
                </div>
              </div>

              <div className="hidden lg:flex items-center justify-center text-slate-400 dark:text-slate-500 shrink-0 px-0.5">
                <ArrowRight size={15} />
              </div>

              {/* Step 4: আদায় */}
              <div className="fin-glass-card fin-card-hover rounded-xl p-3 lg:flex-1 min-w-0">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  ৪. আদায়
                </div>
                <div className="mt-1 text-lg sm:text-[19px] font-bold text-emerald-700 dark:text-emerald-400 leading-tight truncate">
                  <AnimatedMoney value={analytics.kpis.totalCollected} format={numFmt} />
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  সব অ্যাকাউন্টে জমা
                </div>
              </div>

              <div className="hidden lg:flex items-center justify-center text-slate-400 dark:text-slate-500 shrink-0 px-0.5">
                <ArrowRight size={15} />
              </div>

              {/* Step 5: বাকি */}
              <div className="fin-glass-card fin-card-hover rounded-xl p-3 col-span-2 sm:col-span-1 lg:flex-1 min-w-0">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  ৫. বাকি
                </div>
                <div className="mt-1 text-lg sm:text-[19px] font-bold text-amber-700 dark:text-[#E2C255] leading-tight truncate">
                  <AnimatedMoney value={totalDueNet} format={numFmt} />
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                  গ্রাহক: {fmt(analytics.kpis.dueCreatedNet)} · কুরিয়ার: {fmt(analytics.kpis.courierDueNet)}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Two-Column Analytics Split: Left Account Bars, Right Daily Sales vs Collection Chart */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch fin-enter fin-enter-d2">
          {/* Left: অ্যাকাউন্ট অনুযায়ী আদায় */}
          <div className="fin-glass-card rounded-2xl p-4 lg:col-span-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Wallet size={15} className="text-[#D4AF37] shrink-0" />
                <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
                  অ্যাকাউন্ট অনুযায়ী আদায়
                </h2>
              </div>
              <span className="text-[11px] font-semibold tabular-nums text-slate-500 dark:text-slate-400">
                মোট {fmt(analytics.kpis.totalCollected)}
              </span>
            </div>

            {sortedAccounts.length === 0 ? (
              <div className="flex-1 flex items-center justify-center py-8 text-xs text-slate-500">
                কোনো অ্যাকাউন্ট পাওয়া যায়নি।
              </div>
            ) : (
              <div className="space-y-2.5 flex-1">
                {sortedAccounts.map((acc) => {
                  const val = analytics.kpis.collectedByAccount[acc.id] || 0;
                  const barPct =
                    maxAccountCollected > 0 ? Math.min(100, (val / maxAccountCollected) * 100) : 0;
                  const sharePct =
                    analytics.kpis.totalCollected > 0
                      ? Math.round((val / analytics.kpis.totalCollected) * 100)
                      : 0;
                  return (
                    <div key={acc.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                          {acc.name}
                        </span>
                        <span className="tabular-nums shrink-0 text-right">
                          <span className="font-bold text-slate-900 dark:text-white">
                            {fmt(val)}
                          </span>
                          {val > 0 && (
                            <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                              ({formatDigits(sharePct, numFmt)}%)
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-200/75 dark:bg-slate-800/80 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-linear-to-r from-[#B89628] via-[#D4AF37] to-emerald-500 fin-bar-fill"
                          style={{ width: `${val > 0 ? Math.max(4, barPct) : 0}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: দৈনিক বিক্রি বনাম আদায় Area + Bar Chart */}
          <div className="fin-glass-card rounded-2xl p-4 lg:col-span-7 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <BarChart3 size={15} className="text-[#D4AF37] shrink-0" />
                <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
                  দৈনিক বিক্রি বনাম আদায়
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[12px] font-medium text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-slate-800 dark:bg-[#D4AF37]" /> বিক্রি
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" /> আদায়
                </span>
              </div>
            </div>

            {!chartSeries.hasActivity ? (
              <div className="flex-1 min-h-[168px] flex flex-col items-center justify-center text-center rounded-xl bg-slate-50/70 dark:bg-slate-950/40 border border-dashed border-slate-200 dark:border-slate-800 px-4 py-6">
                <BarChart3 size={24} className="text-slate-400 mb-1.5" />
                <p className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
                  এই সময়ে কোনো বিক্রি বা আদায় নেই
                </p>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                  অন্য তারিখ বা ব্র্যান্ড বেছে নিয়ে দেখুন।
                </p>
              </div>
            ) : (
              <div className="flex-1 flex flex-col justify-between gap-2">
                {/* Active day summary strip */}
                {activeChartPoint && (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-slate-100/70 dark:bg-slate-900/60 text-[11px] tabular-nums">
                    <span className="font-semibold text-slate-700 dark:text-slate-200 font-mono">
                      {formatFinDateLabel(activeChartPoint.date, numFmt)}
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-slate-700 dark:text-slate-200">
                        বিক্রি: <strong>{fmt(activeChartPoint.salesRevenue)}</strong>
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-400">
                        আদায়: <strong>{fmt(activeChartPoint.collected)}</strong>
                      </span>
                    </div>
                  </div>
                )}

                {/* Layered SVG area silhouette behind interactive daily bars */}
                <div className="relative h-40">
                  <svg
                    viewBox="0 0 560 132"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    className="absolute inset-0 w-full h-[calc(100%-22px)] pointer-events-none"
                  >
                    <defs>
                      <linearGradient id="finSalesAreaGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#D4AF37" stopOpacity="0.22" />
                        <stop offset="100%" stopColor="#D4AF37" stopOpacity="0.01" />
                      </linearGradient>
                    </defs>
                    {svgAreaPoints.salesArea && (
                      <path d={svgAreaPoints.salesArea} fill="url(#finSalesAreaGrad)" />
                    )}
                    {svgAreaPoints.salesPath && (
                      <path
                        d={svgAreaPoints.salesPath}
                        fill="none"
                        stroke="#D4AF37"
                        strokeOpacity="0.55"
                        strokeWidth="1.5"
                      />
                    )}
                    {svgAreaPoints.collPath && (
                      <path
                        d={svgAreaPoints.collPath}
                        fill="none"
                        stroke="#10b981"
                        strokeOpacity="0.55"
                        strokeWidth="1.5"
                        strokeDasharray="3 3"
                      />
                    )}
                  </svg>

                  <div className="relative z-10 h-full flex items-end gap-1.5 overflow-x-auto">
                    {chartSeries.slice.map((pt, idx) => {
                      const salesPct =
                        pt.salesRevenue > 0
                          ? Math.max(7, Math.round((pt.salesRevenue / chartSeries.maxVal) * 100))
                          : 0;
                      const collPct =
                        pt.collected > 0
                          ? Math.max(7, Math.round((pt.collected / chartSeries.maxVal) * 100))
                          : 0;
                      const isActiveDay =
                        hoveredDayIdx !== null
                          ? hoveredDayIdx === idx
                          : idx === chartSeries.slice.length - 1;
                      return (
                        <button
                          key={pt.date}
                          type="button"
                          onMouseEnter={() => setHoveredDayIdx(idx)}
                          onFocus={() => setHoveredDayIdx(idx)}
                          onClick={() => setHoveredDayIdx(idx)}
                          title={`${formatFinDateLabel(pt.date, numFmt)} · বিক্রি: ${fmt(
                            pt.salesRevenue
                          )} · আদায়: ${fmt(pt.collected)}`}
                          className={`flex-1 min-w-[26px] h-full flex flex-col items-center justify-end gap-1 rounded-lg px-0.5 transition-colors cursor-pointer ${
                            isActiveDay ? 'bg-amber-500/8 dark:bg-[#D4AF37]/10' : ''
                          }`}
                        >
                          <div className="flex-1 w-full flex items-end justify-center gap-1 pt-2">
                            <div
                              style={{ height: `${salesPct}%` }}
                              className="w-2.5 rounded-t bg-slate-800/85 dark:bg-[#D4AF37]/90 fin-bar-fill"
                            />
                            <div
                              style={{ height: `${collPct}%` }}
                              className="w-2.5 rounded-t bg-emerald-500/90 fin-bar-fill"
                            />
                          </div>
                          <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0 pb-0.5">
                            {formatDigits(pt.date.slice(5), numFmt)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Recognized Orders Card Feed (COGS > Revenue => Crimson Border Highlight) */}
        <section className="space-y-3 fin-enter fin-enter-d3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2">
              <ShoppingBag size={16} className="text-[#D4AF37] shrink-0" />
              <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
                স্বীকৃত অর্ডার কার্ড-ফিড ({formatCountDisplay(analytics.orderRows.length, numFmt)})
              </h2>
            </div>
            <span className="text-[12px] text-slate-500 dark:text-slate-400">
              খরচ (COGS) আয়ের চেয়ে বেশি হলে কার্ডে লাল ধার দেখাবে
            </span>
          </div>

          {ledgerLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="fin-glass-card rounded-2xl p-3.5 h-32 fin-skeleton" />
              ))}
            </div>
          ) : pagedOrderRows.length === 0 ? (
            <div className="fin-glass-card rounded-2xl p-8 flex flex-col items-center justify-center text-center">
              <div className="w-12 h-12 rounded-2xl bg-amber-500/12 border border-[#D4AF37]/30 flex items-center justify-center text-[#D4AF37] mb-3">
                <ShoppingBag size={22} />
              </div>
              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-white">
                এই সময়ে কোনো স্বীকৃত অর্ডার নেই
              </h3>
              <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1 max-w-sm">
                নির্বাচিত তারিখ বা ব্র্যান্ড ফিল্টারে কোনো বিক্রয় এন্ট্রি পাওয়া যায়নি। ফিল্টার রিসেট করে পুরো মাসের অর্ডার দেখতে পারেন।
              </p>
              <Button
                variant="outline"
                size="xs"
                onClick={handleResetFilters}
                className="mt-3.5 fin-btn-motion"
              >
                এই মাসের সব ব্র্যান্ড দেখুন
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {pagedOrderRows.map((row) => {
                const bMeta = formatBrandBadgeMeta(row.sellingBrand, subBrands, companySettings);
                return (
                  <article
                    key={row.ledgerId}
                    onClick={() => onOpenOrder?.(row.orderId)}
                    title={
                      row.isBelowCost
                        ? 'লোকসানি মার্জিন: বিক্রয় আয় COGS-এর চেয়ে কম'
                        : 'অর্ডার বিস্তারিত দেখতে ক্লিক করুন'
                    }
                    className={`fin-glass-card fin-card-hover rounded-2xl p-3.5 space-y-2.5 ${
                      onOpenOrder ? 'cursor-pointer' : ''
                    } ${
                      row.isBelowCost
                        ? '!border-rose-400/90 dark:!border-rose-600/80 ring-1 ring-rose-400/35 !bg-rose-50/75 dark:!bg-rose-950/30'
                        : ''
                    }`}
                  >
                    {/* Header row: Invoice + unboxed brand/date metadata */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[13px] font-bold text-slate-900 dark:text-white inline-flex items-center gap-1">
                            <span>{row.invoiceLabel}</span>
                            {onOpenOrder && <ExternalLink size={11} className="opacity-60" />}
                          </span>
                          <span className="text-slate-400 text-[11px]" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                            {bMeta.shortLabel}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                          {row.customerName}
                        </div>
                      </div>

                      <div className="text-right shrink-0 space-y-0.5">
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {formatFinDateLabel(row.date, numFmt)}
                        </div>
                        <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                          {ORDER_STATUS_BN[row.status] || row.status}
                        </div>
                      </div>
                    </div>

                    {row.isBelowCost && (
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                        <AlertTriangle size={12} className="shrink-0" />
                        <span>খরচ (COGS) আয়ের চেয়ে বেশি</span>
                      </div>
                    )}

                    {/* Compact 4-column metric bar */}
                    <div className="grid grid-cols-4 gap-1.5 pt-2 border-t border-slate-200/60 dark:border-slate-800/80 text-[12px] tabular-nums">
                      <div>
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          আয়
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {fmt(row.revenue)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          COGS
                        </span>
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          {fmt(row.cogs)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          মোট লাভ
                        </span>
                        <span
                          className={`font-bold ${
                            row.isBelowCost
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {fmt(row.grossProfit)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          {row.due > 0 ? 'বাকি' : 'পরিশোধিত'}
                        </span>
                        <span
                          className={`font-semibold ${
                            row.due > 0
                              ? 'text-amber-700 dark:text-[#E2C255]'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {row.due > 0 ? fmt(row.due) : fmt(row.paid)}
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {(analytics.orderRows.length > PAGE_SIZE || ledgerHasMore) && (
            <div className="fin-glass-card rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span className="tabular-nums">
                পৃষ্ঠা {formatCountDisplay(ordersPage + 1, numFmt)} /{' '}
                {formatCountDisplay(ordersTotalPages, numFmt)}
                {ledgerHasMore ? ' · আরো তথ্য আছে' : ''}
              </span>
              <div className="flex items-center gap-1.5">
                {ledgerHasMore && (
                  <Button
                    variant="secondary"
                    size="xs"
                    isLoading={loadingMoreOrders}
                    onClick={() => void handleLoadMoreSales()}
                    className="fin-btn-motion"
                  >
                    আরো লোড (+{formatCountDisplay(PAGE_SIZE, numFmt)})
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={ordersPage <= 0}
                  onClick={() => setOrdersPage((p) => Math.max(0, p - 1))}
                  leftIcon={<ChevronLeft size={12} />}
                  className="fin-btn-motion"
                >
                  আগের
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={ordersPage + 1 >= ordersTotalPages}
                  onClick={() => setOrdersPage((p) => Math.min(ordersTotalPages - 1, p + 1))}
                  rightIcon={<ChevronRight size={12} />}
                  className="fin-btn-motion"
                >
                  পরের
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>
    </FinanceShell>
  );
};

export default FinanceSalesCollectionView;
