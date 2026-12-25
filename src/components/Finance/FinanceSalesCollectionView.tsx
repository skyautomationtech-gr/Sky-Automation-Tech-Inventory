import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  ShoppingBag,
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
import { formatBDTAmount, formatDigits, formatFinDateLabel } from '../../finance/format';
import { formatBrandBadgeMeta, getSellingSubBrands } from '../../utils/subBrands';
import { Badge, Button, EmptyState, useToast } from '../../design-system';
import { FinanceHeaderBar } from './FinanceHeaderBar';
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

  const ordersTotalPages = Math.max(1, Math.ceil(analytics.orderRows.length / PAGE_SIZE));
  const pagedOrderRows = useMemo(() => {
    const idx = Math.min(ordersPage, ordersTotalPages - 1);
    return analytics.orderRows.slice(idx * PAGE_SIZE, (idx + 1) * PAGE_SIZE);
  }, [analytics.orderRows, ordersPage, ordersTotalPages]);

  const maxAccountCollected = useMemo(() => {
    return accounts.reduce((m, acc) => Math.max(m, analytics.kpis.collectedByAccount[acc.id] || 0), 0);
  }, [accounts, analytics.kpis.collectedByAccount]);

  const chartSeries = useMemo(() => {
    const slice = analytics.dailySeries.slice(-14);
    const maxVal = slice.reduce((m, pt) => Math.max(m, pt.salesRevenue, pt.collected), 1);
    const hasActivity = slice.some((pt) => pt.salesRevenue > 0 || pt.collected > 0);
    return { slice, maxVal, hasActivity };
  }, [analytics.dailySeries]);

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
    <div className="space-y-3.5">
      <FinanceHeaderBar
        activeTab="fin_sales"
        onNavigate={onNavigate}
        settings={settings}
        loading={ledgerLoading}
        onRefresh={() => void loadSalesLedger(true)}
        numberFormat={numFmt}
      />

      {ledgerError && (
        <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 fin-enter">
          <AlertCircle size={14} className="shrink-0" />
          <span>{ledgerError}</span>
        </div>
      )}

      {/* Filters & Exports */}
      <div className="fin-glass-card rounded-2xl p-3 fin-enter">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['today', 'আজ'],
                ['this_week', 'এই সপ্তাহ'],
                ['this_month', 'এই মাস'],
                ['last_month', 'গত মাস'],
                ['custom', 'কাস্টম'],
              ] as Array<[SalesDatePreset, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => handlePresetChange(key)}
                title={key === 'this_week' ? 'শনিবার থেকে শুক্রবার (Asia/Dhaka)' : undefined}
                className={`fin-btn-motion px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  datePreset === key
                    ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                    : 'bg-slate-100/80 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
                }`}
              >
                {label}
              </button>
            ))}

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
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono text-slate-900 dark:text-white"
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
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono text-slate-900 dark:text-white"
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
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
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
              className="fin-btn-motion"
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
              className="fin-btn-motion"
            >
              PDF
            </Button>
          </div>
        </div>
      </div>

      {/* 6 Compact KPI Cards */}
      {ledgerLoading ? (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-2.5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="fin-glass-card rounded-2xl p-3 space-y-2 animate-pulse">
              <div className="h-3 w-20 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-6 w-24 rounded bg-slate-200 dark:bg-slate-800" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-2.5 fin-enter fin-enter-d1">
          <div className="fin-glass-card fin-card-hover rounded-2xl p-3" title="হিসাব খাত: পণ্য বিক্রি (4000)">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              পণ্য বিক্রি
            </div>
            <div className="mt-1 text-lg sm:text-[20px] leading-tight font-bold text-slate-900 dark:text-white">
              <AnimatedMoney value={analytics.kpis.productSalesRevenue} format={numFmt} />
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {formatCountDisplay(analytics.kpis.recognizedOrderCount, numFmt)}টি অর্ডার
            </div>
          </div>

          <div className="fin-glass-card fin-card-hover rounded-2xl p-3" title="হিসাব খাত: COGS (5000)">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              পণ্যের খরচ (COGS)
            </div>
            <div className="mt-1 text-lg sm:text-[20px] leading-tight font-bold text-slate-900 dark:text-white">
              <AnimatedMoney value={analytics.kpis.cogs} format={numFmt} />
            </div>
          </div>

          <div className="fin-glass-card fin-card-hover rounded-2xl p-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              মোট লাভ
            </div>
            <div
              className={`mt-1 text-lg sm:text-[20px] leading-tight font-bold ${
                analytics.kpis.grossProfit >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              <AnimatedMoney value={analytics.kpis.grossProfit} format={numFmt} />
            </div>
            {analytics.kpis.belowCostCount > 0 && (
              <div className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold mt-0.5 tabular-nums">
                {formatCountDisplay(analytics.kpis.belowCostCount, numFmt)}টি লোকসানি অর্ডার
              </div>
            )}
          </div>

          <div
            className="fin-glass-card fin-card-hover rounded-2xl p-3"
            title="ধরে রাখা ডেলিভারি চার্জ খাত: 2150"
          >
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              ডেলিভারি মার্জিন / ধরে রাখা
            </div>
            <div className="mt-1 text-lg sm:text-[20px] leading-tight font-bold text-slate-900 dark:text-white">
              <AnimatedMoney value={analytics.kpis.deliveryMarginAndIncome} format={numFmt} />
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              ধরে রাখা: {fmt(analytics.kpis.deliveryHeldNet)}
            </div>
          </div>

          <div className="fin-glass-card fin-card-hover rounded-2xl p-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              মোট আদায়
            </div>
            <div className="mt-1 text-lg sm:text-[20px] leading-tight font-bold text-emerald-700 dark:text-emerald-400">
              <AnimatedMoney value={analytics.kpis.totalCollected} format={numFmt} />
            </div>
          </div>

          <div className="fin-glass-card fin-card-hover rounded-2xl p-3">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              বাকি
            </div>
            <div className="mt-1.5 space-y-1 text-[12px] tabular-nums">
              <div
                className="flex items-center justify-between gap-1.5"
                title="হিসাব খাত: গ্রাহকের পাওনা (1310)"
              >
                <span className="text-slate-600 dark:text-slate-400 truncate">গ্রাহকের কাছে</span>
                <span className="font-bold text-slate-900 dark:text-white shrink-0">
                  {fmt(analytics.kpis.dueCreatedNet)}
                </span>
              </div>
              <div
                className="flex items-center justify-between gap-1.5"
                title="হিসাব খাত: কুরিয়ারের পাওনা (1300)"
              >
                <span className="text-slate-600 dark:text-slate-400 truncate">কুরিয়ারের কাছে</span>
                <span className="font-bold text-amber-700 dark:text-[#E2C255] shrink-0">
                  {fmt(analytics.kpis.courierDueNet)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Account Collection Breakdown + Compact Daily Sales vs Collection Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 fin-enter fin-enter-d2">
        <div className="fin-glass-card rounded-2xl p-3.5">
          <div className="flex items-center gap-2 mb-3">
            <Wallet size={15} className="text-[#D4AF37]" />
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
              অ্যাকাউন্ট অনুযায়ী আদায়
            </h2>
          </div>

          {accounts.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">কোনো অ্যাকাউন্ট পাওয়া যায়নি।</p>
          ) : (
            <div className="space-y-2">
              {accounts.map((acc) => {
                const val = analytics.kpis.collectedByAccount[acc.id] || 0;
                const pct = maxAccountCollected > 0 ? Math.min(100, (val / maxAccountCollected) * 100) : 0;
                return (
                  <div key={acc.id} className="space-y-1">
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                        {acc.name}
                      </span>
                      <span className="font-semibold tabular-nums text-slate-900 dark:text-white shrink-0 ml-2">
                        {fmt(val)}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200/70 dark:bg-slate-800/80 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#D4AF37] fin-bar-fill"
                        style={{ width: `${val > 0 ? Math.max(4, pct) : 0}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="fin-glass-card rounded-2xl p-3.5 lg:col-span-2 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2">
              <BarChart3 size={15} className="text-[#D4AF37]" />
              <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
                দৈনিক বিক্রি বনাম আদায়
              </h2>
            </div>
            <div className="flex items-center gap-3 text-[12px] font-medium text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-slate-800 dark:bg-[#D4AF37]" /> বিক্রি
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" /> আদায়
              </span>
            </div>
          </div>

          {!chartSeries.hasActivity ? (
            <div className="flex-1 min-h-[136px] flex flex-col items-center justify-center text-center rounded-xl bg-slate-50/70 dark:bg-slate-950/40 px-4 py-6">
              <BarChart3 size={22} className="text-slate-400 mb-1.5" />
              <p className="text-[13px] font-medium text-slate-700 dark:text-slate-300">
                এই সময়ে কোনো বিক্রি বা আদায় নেই
              </p>
              <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5">
                অন্য তারিখ বা ব্র্যান্ড বেছে নিয়ে দেখুন।
              </p>
            </div>
          ) : (
            <div className="h-36 flex items-end gap-1.5 pt-2 overflow-x-auto">
              {chartSeries.slice.map((pt) => {
                const salesPct =
                  pt.salesRevenue > 0 ? Math.max(6, Math.round((pt.salesRevenue / chartSeries.maxVal) * 100)) : 0;
                const collPct =
                  pt.collected > 0 ? Math.max(6, Math.round((pt.collected / chartSeries.maxVal) * 100)) : 0;
                return (
                  <div
                    key={pt.date}
                    title={`${formatFinDateLabel(pt.date, numFmt)} · বিক্রি: ${fmt(pt.salesRevenue)} · আদায়: ${fmt(pt.collected)}`}
                    className="flex-1 min-w-[26px] h-full flex flex-col items-center justify-end gap-1"
                  >
                    <div className="flex-1 w-full flex items-end justify-center gap-1">
                      <div
                        style={{ height: `${salesPct}%` }}
                        className="w-2.5 rounded-t bg-slate-800 dark:bg-[#D4AF37] fin-bar-fill"
                      />
                      <div
                        style={{ height: `${collPct}%` }}
                        className="w-2.5 rounded-t bg-emerald-500 fin-bar-fill"
                      />
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                      {formatDigits(pt.date.slice(5), numFmt)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Recognized Orders Table */}
      <div className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d3">
        <div className="px-3.5 py-2.5 border-b border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShoppingBag size={15} className="text-[#D4AF37]" />
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
              স্বীকৃত অর্ডার ({formatCountDisplay(analytics.orderRows.length, numFmt)})
            </h2>
          </div>
          <span className="text-[12px] text-slate-500 dark:text-slate-400">
            লাল সারি মানে খরচ (COGS) আয়ের চেয়ে বেশি
          </span>
        </div>

        {ledgerLoading ? (
          <div className="p-4 space-y-2.5 animate-pulse">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="h-9 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
            ))}
          </div>
        ) : pagedOrderRows.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<ShoppingBag size={24} className="text-slate-400" />}
              title="এই সময়ে কোনো স্বীকৃত অর্ডার নেই"
              description="তারিখের পরিসর বা ব্র্যান্ড ফিল্টার বদলে আবার দেখুন।"
            />
          </div>
        ) : (
          <>
            {/* Desktop Compact Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-[13px] border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-950/50 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-3">তারিখ</th>
                    <th className="py-2 px-3">ইনভয়েস</th>
                    <th className="py-2 px-3">ব্র্যান্ড</th>
                    <th className="py-2 px-3">গ্রাহক</th>
                    <th className="py-2 px-3 text-right">আয়</th>
                    <th className="py-2 px-3 text-right">COGS</th>
                    <th className="py-2 px-3 text-right">মোট লাভ</th>
                    <th className="py-2 px-3 text-right">পরিশোধিত</th>
                    <th className="py-2 px-3 text-right">বাকি</th>
                    <th className="py-2 px-3">অবস্থা</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100/80 dark:divide-slate-800/70">
                  {pagedOrderRows.map((row) => {
                    const bMeta = formatBrandBadgeMeta(row.sellingBrand, subBrands, companySettings);
                    return (
                      <tr
                        key={row.ledgerId}
                        onClick={() => onOpenOrder?.(row.orderId)}
                        title={
                          row.isBelowCost
                            ? 'লোকসানি মার্জিন: বিক্রয় আয় COGS-এর চেয়ে কম'
                            : 'অর্ডার বিস্তারিত দেখতে ক্লিক করুন'
                        }
                        className={`transition-colors ${onOpenOrder ? 'cursor-pointer' : ''} ${
                          row.isBelowCost
                            ? 'bg-rose-50/80 dark:bg-rose-950/35 hover:bg-rose-100/70 dark:hover:bg-rose-950/50'
                            : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/35'
                        }`}
                      >
                        <td className="py-2 px-3 font-mono text-[12px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatFinDateLabel(row.date, numFmt)}
                        </td>
                        <td className="py-2 px-3 font-mono text-[12px] font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            <span>{row.invoiceLabel}</span>
                            {onOpenOrder && <ExternalLink size={10} className="opacity-60" />}
                          </span>
                        </td>
                        <td className="py-2 px-3">
                          <span
                            style={bMeta.badgeStyle}
                            className="inline-flex px-1.5 py-0.5 rounded border text-[10px] font-bold"
                          >
                            {bMeta.shortLabel}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-800 dark:text-slate-200 max-w-[180px] truncate">
                          {row.customerName}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-800 dark:text-slate-200">
                          {fmt(row.revenue)}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-600 dark:text-slate-300">
                          {fmt(row.cogs)}
                        </td>
                        <td
                          className={`py-2 px-3 text-right tabular-nums font-semibold ${
                            row.isBelowCost
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            {row.isBelowCost && <AlertTriangle size={11} />}
                            <span>{fmt(row.grossProfit)}</span>
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                          {fmt(row.paid)}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-slate-600 dark:text-slate-300">
                          {fmt(row.due)}
                        </td>
                        <td className="py-2 px-3">
                          <Badge variant={row.status === 'Delivered' ? 'success' : 'info'} size="xs">
                            {ORDER_STATUS_BN[row.status] || row.status}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Compact Card List */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80">
              {pagedOrderRows.map((row) => {
                const bMeta = formatBrandBadgeMeta(row.sellingBrand, subBrands, companySettings);
                return (
                  <div
                    key={row.ledgerId}
                    onClick={() => onOpenOrder?.(row.orderId)}
                    className={`p-3 space-y-1.5 ${
                      row.isBelowCost ? 'bg-rose-50/75 dark:bg-rose-950/30' : ''
                    } ${onOpenOrder ? 'cursor-pointer active:bg-slate-100/70 dark:active:bg-slate-800/50' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-[12px] font-bold text-slate-900 dark:text-white truncate">
                          {row.invoiceLabel}
                        </span>
                        <span
                          style={bMeta.badgeStyle}
                          className="inline-flex px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0"
                        >
                          {bMeta.shortLabel}
                        </span>
                      </div>
                      <Badge variant={row.status === 'Delivered' ? 'success' : 'info'} size="xs">
                        {ORDER_STATUS_BN[row.status] || row.status}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between text-[12px] text-slate-600 dark:text-slate-300">
                      <span className="truncate font-medium">{row.customerName}</span>
                      <span className="font-mono text-[11px] shrink-0 ml-2">
                        {formatFinDateLabel(row.date, numFmt)}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-1 text-[12px] tabular-nums">
                      <div>
                        <span className="text-[10px] text-slate-500 block">আয়</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {fmt(row.revenue)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-500 block">লাভ</span>
                        <span
                          className={`font-semibold ${
                            row.isBelowCost
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {fmt(row.grossProfit)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-slate-500 block">বাকি</span>
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {fmt(row.due)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {(analytics.orderRows.length > PAGE_SIZE || ledgerHasMore) && (
          <div className="px-3.5 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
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
      </div>
    </div>
  );
};

export default FinanceSalesCollectionView;
