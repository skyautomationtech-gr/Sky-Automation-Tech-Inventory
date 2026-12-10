import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Layers,
  Loader2,
  Play,
  ShieldCheck,
  ShoppingBag,
  Truck,
  Wallet,
} from 'lucide-react';
import type { DocumentSnapshot } from 'firebase/firestore';
import type {
  FinAccount,
  FinCourier,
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
import {
  applyBackfillEntries,
  computeBackfillBalancePreviews,
  previewBackfillFromDate,
  rebuildOrderDraftEntries,
  type BackfillAccountBalancePreview,
  type BackfillDraftItem,
  type BackfillOrderItemDraft,
  type BackfillPreviewResult,
} from '../../finance/salesPosting';
import type { FinanceTabCommonProps } from '../../finance/tabRegistry';
import { formatBDTAmount, formatDigits, formatFinDateLabel, roundMoney2 } from '../../finance/format';
import { FINANCE_OPENING_DATE } from '../../finance/openingDefaults';
import { setKillSwitchEnabled, useQuotaGuardConfig } from '../../firebase/quotaGuardConfig';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { formatBrandBadgeMeta, getSellingSubBrands } from '../../utils/subBrands';
import { Badge, Button, Card, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar } from './FinanceHeaderBar';
import { NumberInput } from './NumberInput';

type SalesSubMode = 'ledger' | 'backfill';

const PAGE_SIZE = 30;

export const FinanceSalesCollectionView: React.FC<FinanceTabCommonProps> = ({
  user,
  subBrands,
  companySettings,
  onNavigate,
  onOpenOrder,
}) => {
  const { showToast } = useToast();
  const quotaConfig = useQuotaGuardConfig();

  const [subMode, setSubMode] = useState<SalesSubMode>('ledger');
  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);

  // ==========================================
  // 1. PRIMARY: SALES & COLLECTION LEDGER VIEW (Default: This Week in Asia/Dhaka)
  // ==========================================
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

  // ==========================================
  // 2. SECONDARY: MANUAL BOUNDED BACKFILL DRY-RUN QUEUE
  // ==========================================
  const [bfFromDate, setBfFromDate] = useState(FINANCE_OPENING_DATE);
  const [bfToDate, setBfToDate] = useState(() => getDhakaIsoDate());
  const [bfMaxDocs, setBfMaxDocs] = useState<number>(50);
  const [bfScanConfirmOpen, setBfScanConfirmOpen] = useState(false);
  const [bfLoading, setBfLoading] = useState(false);
  const [bfLoadedOnce, setBfLoadedOnce] = useState(false);
  const [bfErrorMsg, setBfErrorMsg] = useState<string | null>(null);
  const [bfSuccessMsg, setBfSuccessMsg] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<BackfillPreviewResult | null>(null);
  const [draftItems, setDraftItems] = useState<BackfillDraftItem[]>([]);
  const [bfOrdersById, setBfOrdersById] = useState<Map<string, Order>>(() => new Map());
  const [existingLedgerIds, setExistingLedgerIds] = useState<Set<string>>(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);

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
        if (loadedSettings.openingDate) {
          setBfFromDate((prev) =>
            prev === FINANCE_OPENING_DATE ? loadedSettings.openingDate || FINANCE_OPENING_DATE : prev
          );
        }
        setAccounts(loadedAccounts);
        setLedgerEntries(fetched.entries);
        setReversedIds(fetched.reversedIds);
        setOrdersById(fetched.ordersById);
        setDailySummaries(fetched.dailySummaries);
        setGlobalSummary(fetched.globalSummary);
        setLedgerHasMore(fetched.hasMore);
        setLedgerLastDoc(fetched.lastDoc);
      } catch (err: any) {
        const msg = err?.message || 'Failed to load Sales & Collection ledger analytics.';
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
      showToast(err?.message || 'Could not load more sales entries.', 'error');
    } finally {
      setLoadingMoreOrders(false);
    }
  };

  useEffect(() => {
    void loadSalesLedger(false);
  }, [loadSalesLedger]);

  // Manual bounded scan ONLY — never auto-runs on tab switch
  const loadBackfillPreview = useCallback(
    async (forceRefresh = false) => {
      setBfScanConfirmOpen(false);
      setBfLoading(true);
      setBfErrorMsg(null);
      try {
        const loadedSettings = await getFinSettings({ forceRefresh });
        setSettings(loadedSettings);
        const fromDate = bfFromDate || loadedSettings.openingDate || FINANCE_OPENING_DATE;
        const res = await previewBackfillFromDate(fromDate, user, {
          toDate: bfToDate || undefined,
          maxDocsPerCollection: bfMaxDocs,
        });
        setPreviewData(res.preview);
        setDraftItems(res.preview.items);
        setBfOrdersById(res.ordersById);
        setExistingLedgerIds(res.existingLedgerIds);
        setBfLoadedOnce(true);
      } catch (err: any) {
        const msg = err?.message || 'Failed to build Backfill preview.';
        setBfErrorMsg(msg);
        showToast(msg, 'error');
      } finally {
        setBfLoading(false);
      }
    },
    [bfFromDate, bfToDate, bfMaxDocs, user, showToast]
  );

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
        dailySeries: summaryBased.dailySeries.length > 0 ? summaryBased.dailySeries : ledgerComputed.dailySeries,
        orderRows: ledgerComputed.orderRows,
      };
    }
    return ledgerComputed;
  }, [ledgerEntries, reversedIds, ordersById, accounts, startDate, endDate, brandFilter, dailySummaries, globalSummary]);

  const ordersTotalPages = Math.max(1, Math.ceil(analytics.orderRows.length / PAGE_SIZE));
  const pagedOrderRows = useMemo(() => {
    const idx = Math.min(ordersPage, ordersTotalPages - 1);
    return analytics.orderRows.slice(idx * PAGE_SIZE, (idx + 1) * PAGE_SIZE);
  }, [analytics.orderRows, ordersPage, ordersTotalPages]);

  const chartSeries = useMemo(() => {
    const slice = analytics.dailySeries.slice(-14);
    const maxVal = slice.reduce(
      (m, pt) => Math.max(m, pt.salesRevenue, pt.collected),
      1
    );
    return { slice, maxVal };
  }, [analytics.dailySeries]);

  const handleExport = async (kind: 'excel' | 'pdf') => {
    if (exporting) return;
    setExporting(kind);
    try {
      const columns = [
        { key: 'date', header: 'Date', width: 13 },
        { key: 'invoice', header: 'Invoice', width: 16 },
        { key: 'brand', header: 'Brand', width: 10 },
        { key: 'customer', header: 'Customer', width: 22 },
        { key: 'revenue', header: 'Revenue', numeric: true, width: 14 },
        { key: 'cogs', header: 'COGS', numeric: true, width: 14 },
        { key: 'grossProfit', header: 'Gross Profit', numeric: true, width: 14 },
        { key: 'paid', header: 'Paid', numeric: true, width: 14 },
        { key: 'due', header: 'Due', numeric: true, width: 14 },
        { key: 'status', header: 'Status', width: 14 },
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
        status: r.status,
        __negativeFlag: r.isBelowCost,
      }));
      const filterSummary = `${startDate || 'All'} to ${endDate || 'Today'} · Brand: ${brandFilter}`;
      if (kind === 'excel') {
        await exportFinanceTableToExcel({
          title: 'Sales & Collection Report',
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
          title: 'Sales & Collection Report',
          filename: `sales_collection_${brandFilter.toLowerCase()}`,
          brandCode: brandFilter,
          filterSummary,
          columns,
          rows,
          kpis: [
            { label: 'Product Sales (4000)', value: fmt(analytics.kpis.productSalesRevenue) },
            { label: 'COGS (5000)', value: fmt(analytics.kpis.cogs) },
            { label: 'Gross Profit', value: fmt(analytics.kpis.grossProfit) },
            { label: 'Total Collected', value: fmt(analytics.kpis.totalCollected) },
          ],
          numberFormat: numFmt,
          subBrands,
          companySettings,
        });
      }
      showToast(`Exported Sales & Collection ${kind.toUpperCase()}.`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Export failed.', 'error');
    } finally {
      setExporting(null);
    }
  };

  // Backfill helpers
  const bfAccountsById = useMemo(() => {
    const map = new Map<string, FinAccount>();
    for (const acc of previewData?.accountsBefore || []) {
      map.set(acc.id, acc);
    }
    return map;
  }, [previewData]);

  const balancePreviews: BackfillAccountBalancePreview[] = useMemo(() => {
    if (!previewData) return [];
    return computeBackfillBalancePreviews(previewData.accountsBefore, draftItems);
  }, [previewData, draftItems]);

  const selectedItems = useMemo(
    () => draftItems.filter((it) => it.selected && it.proposedEntries.length > 0),
    [draftItems]
  );

  const selectedLedgerCount = useMemo(
    () => selectedItems.reduce((sum, it) => sum + it.proposedEntries.length, 0),
    [selectedItems]
  );

  const updateOrderDraft = (
    orderKey: string,
    patch: Partial<
      Pick<
        BackfillOrderItemDraft,
        | 'courierId'
        | 'deliveryType'
        | 'deliveryChargeBilled'
        | 'courierFeeActual'
        | 'payCourierFeeNow'
        | 'payCourierFeeAccountId'
        | 'selected'
      >
    >
  ) => {
    if (!previewData) return;
    setDraftItems((prev) =>
      prev.map((item) => {
        if (item.kind !== 'order' || item.key !== orderKey) return item;
        const order = bfOrdersById.get(item.orderId);
        if (!order) return item;
        const merged: BackfillOrderItemDraft = { ...item, ...patch };
        if (patch.courierId && previewData.couriers.length > 0) {
          const foundC = previewData.couriers.find((c) => c.id === patch.courierId);
          if (foundC) {
            merged.deliveryType = foundC.deliveryType;
            merged.courierName = foundC.name;
            if (foundC.deliveryType === 'own_delivery') {
              merged.courierFeeActual = 0;
              merged.payCourierFeeNow = false;
            }
          }
        }
        return rebuildOrderDraftEntries(
          merged,
          order,
          bfAccountsById,
          previewData.couriers,
          previewData.settings,
          existingLedgerIds,
          user
        );
      })
    );
  };

  const toggleAdvanceDraft = (key: string, selected: boolean) => {
    setDraftItems((prev) =>
      prev.map((item) => (item.key === key ? { ...item, selected } : item))
    );
  };

  const toggleAllSelected = (selected: boolean) => {
    setDraftItems((prev) => prev.map((item) => ({ ...item, selected })));
  };

  const handleApplyBackfill = async () => {
    if (applying || selectedItems.length === 0) return;
    setApplying(true);
    setBfErrorMsg(null);
    setBfSuccessMsg(null);
    try {
      const res = await applyBackfillEntries(draftItems, user);
      setConfirmOpen(false);
      const msg = `Posted ${res.postedCount} ledger entr${res.postedCount === 1 ? 'y' : 'ies'}${
        res.skippedDuplicatesCount > 0
          ? ` (${res.skippedDuplicatesCount} already existed & skipped cleanly)`
          : ''
      }.`;
      setBfSuccessMsg(msg);
      showToast(msg, 'success');
      await Promise.all([loadBackfillPreview(true), loadSalesLedger(true)]);
    } catch (err: any) {
      const msg = err?.message || 'Failed to apply backfill to Finance ledger.';
      setBfErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setApplying(false);
    }
  };

  const orderDrafts = draftItems.filter((i): i is BackfillOrderItemDraft => i.kind === 'order');
  const advanceDrafts = draftItems.filter((i) => i.kind === 'pre_order_advance');
  const nonZeroPreviews = balancePreviews.filter((p) => Math.abs(p.delta) > 0.001);

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_sales"
        onNavigate={onNavigate}
        settings={settings}
        loading={subMode === 'ledger' ? ledgerLoading : bfLoading}
        onRefresh={() => {
          if (subMode === 'ledger') {
            void loadSalesLedger(true);
          } else {
            if (!quotaConfig.killSwitches.financeBackfillScan) {
              showToast('Enable Backfill Scanner first to scan Firestore.', 'warning');
              return;
            }
            setBfScanConfirmOpen(true);
          }
        }}
        numberFormat={numFmt}
      />

      {/* Mode Switch: Ledger Sales & Collection vs Backfill Dry-Run Queue */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-slate-900/85 backdrop-blur-md">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubMode('ledger')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
              subMode === 'ledger'
                ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Sales &amp; Collection Ledger
          </button>
          <button
            type="button"
            onClick={() => setSubMode('backfill')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
              subMode === 'backfill'
                ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <span>2026-12-01 Backfill Queue</span>
            {bfLoadedOnce && draftItems.length > 0 && (
              <Badge variant="warning" size="xs">
                {formatDigits(draftItems.length, numFmt)}
              </Badge>
            )}
          </button>
        </div>

        <div className="text-[11px] text-slate-500 dark:text-slate-400">
          Recognition:{' '}
          <strong className="text-slate-800 dark:text-slate-200">
            {settings.saleRecognitionPoint === 'delivered' ? 'On Delivered' : 'On Confirmation'}
          </strong>
        </div>
      </div>

      {subMode === 'ledger' ? (
        <>
          {ledgerError && (
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              <AlertCircle size={14} className="shrink-0" />
              <span>{ledgerError}</span>
            </div>
          )}

          {/* Filters + Exports */}
          <Card padding="sm">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['today', 'Today'],
                    ['this_week', 'This Week (Sat–Fri)'],
                    ['this_month', 'This Month'],
                    ['last_month', 'Last Month'],
                    ['custom', 'Custom'],
                  ] as Array<[SalesDatePreset, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handlePresetChange(key)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      datePreset === key
                        ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                ))}

                {datePreset === 'custom' && (
                  <div className="flex items-center gap-1.5 ml-1">
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono"
                    />
                    <span className="text-xs text-slate-400">to</span>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono"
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
                  aria-label="Filter by selling brand"
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                >
                  <option value="ALL">All Brands</option>
                  {sellingSubBrands.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.name} ({sb.shortCode})
                    </option>
                  ))}
                </select>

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

          {/* KPI Strip strictly from fin_ledger */}
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            <Card padding="sm">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Product Sales (4000)
              </div>
              <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-white">
                {fmt(analytics.kpis.productSalesRevenue)}
              </div>
              <div className="text-[10px] text-slate-500 mt-0.5">
                {formatDigits(analytics.kpis.recognizedOrderCount, numFmt)} orders
              </div>
            </Card>

            <Card padding="sm">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                COGS (5000)
              </div>
              <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-white">
                {fmt(analytics.kpis.cogs)}
              </div>
            </Card>

            <Card padding="sm">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Gross Profit
              </div>
              <div
                className={`mt-1 text-base font-mono font-bold ${
                  analytics.kpis.grossProfit >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {fmt(analytics.kpis.grossProfit)}
              </div>
              {analytics.kpis.belowCostCount > 0 && (
                <div className="text-[10px] text-rose-600 dark:text-rose-400 font-semibold mt-0.5">
                  {formatDigits(analytics.kpis.belowCostCount, numFmt)} negative margin
                </div>
              )}
            </Card>

            <Card padding="sm">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Delivery Margin / Held
              </div>
              <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-white">
                {fmt(analytics.kpis.deliveryMarginAndIncome)}
              </div>
              <div className="text-[10px] text-slate-500 mt-0.5">
                Held 2150: {fmt(analytics.kpis.deliveryHeldNet)}
              </div>
            </Card>

            <Card padding="sm">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Total Collected
              </div>
              <div className="mt-1 text-base font-mono font-bold text-emerald-700 dark:text-emerald-400">
                {fmt(analytics.kpis.totalCollected)}
              </div>
            </Card>

            <Card padding="sm">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Due / Courier Created
              </div>
              <div className="mt-1 text-xs font-mono font-bold text-slate-900 dark:text-white">
                Cust 1310: {fmt(analytics.kpis.dueCreatedNet)}
              </div>
              <div className="text-xs font-mono font-semibold text-amber-700 dark:text-[#E2C255] mt-0.5">
                Cour 1300: {fmt(analytics.kpis.courierDueNet)}
              </div>
            </Card>
          </div>

          {/* Collected by Account Breakdown Pills + Daily Sales vs Collection Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <Card
              header={
                <div className="flex items-center gap-2">
                  <Wallet size={14} className="text-[#D4AF37]" />
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                    Collected by Account
                  </h2>
                </div>
              }
              padding="sm"
            >
              <div className="space-y-2">
                {accounts.map((acc) => {
                  const val = analytics.kpis.collectedByAccount[acc.id] || 0;
                  return (
                    <div
                      key={acc.id}
                      className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50/80 dark:bg-slate-950/50 text-xs"
                    >
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {acc.name}
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white">
                        {fmt(val)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </Card>

            <Card
              className="lg:col-span-2"
              header={
                <div className="flex items-center justify-between w-full">
                  <div className="flex items-center gap-2">
                    <BarChart3 size={14} className="text-[#D4AF37]" />
                    <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      Daily Sales vs Collections
                    </h2>
                  </div>
                  <div className="flex items-center gap-3 text-[10px] font-semibold">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-xs bg-slate-800 dark:bg-[#D4AF37]" /> Sales
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" /> Collected
                    </span>
                  </div>
                </div>
              }
              padding="sm"
            >
              {chartSeries.slice.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  No sales or collections posted in this range.
                </div>
              ) : (
                <div className="h-44 flex items-end gap-2 pt-3 overflow-x-auto">
                  {chartSeries.slice.map((pt) => {
                    const salesH = Math.max(
                      pt.salesRevenue > 0 ? 4 : 0,
                      Math.round((pt.salesRevenue / chartSeries.maxVal) * 118)
                    );
                    const collH = Math.max(
                      pt.collected > 0 ? 4 : 0,
                      Math.round((pt.collected / chartSeries.maxVal) * 118)
                    );
                    return (
                      <div
                        key={pt.date}
                        title={`${pt.date} · Sales: ${fmt(pt.salesRevenue)} · Collected: ${fmt(pt.collected)}`}
                        className="flex-1 min-w-[28px] flex flex-col items-center gap-1"
                      >
                        <div className="h-32 w-full flex items-end justify-center gap-1">
                          <div
                            style={{ height: `${salesH}px` }}
                            className="w-2.5 rounded-t bg-slate-800 dark:bg-[#D4AF37] transition-all"
                          />
                          <div
                            style={{ height: `${collH}px` }}
                            className="w-2.5 rounded-t bg-emerald-500 transition-all"
                          />
                        </div>
                        <span className="text-[9px] font-mono text-slate-500 dark:text-slate-400">
                          {formatDigits(pt.date.slice(5), numFmt)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>

          {/* Recognized Orders Table (30 per page) */}
          <Card
            header={
              <div className="flex items-center justify-between w-full">
                <div className="flex items-center gap-2">
                  <ShoppingBag size={14} className="text-[#D4AF37]" />
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                    Recognized Orders ({formatDigits(analytics.orderRows.length, numFmt)})
                  </h2>
                </div>
                <span className="text-[11px] text-slate-500">
                  Click any order to view detail · Red rows indicate COGS &gt; Revenue
                </span>
              </div>
            }
            padding="none"
          >
            {ledgerLoading ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 size={15} className="animate-spin text-[#D4AF37]" />
                <span>Loading recognized sales from fin_ledger...</span>
              </div>
            ) : pagedOrderRows.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<ShoppingBag size={24} className="text-slate-400" />}
                  title="No recognized sales in selected range"
                  description="Adjust the date preset or brand filter, or post historical sales from the Backfill Queue."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-[10px] font-bold uppercase text-slate-500">
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3">Invoice</th>
                      <th className="py-2.5 px-3">Brand</th>
                      <th className="py-2.5 px-3">Customer</th>
                      <th className="py-2.5 px-3 text-right">Revenue</th>
                      <th className="py-2.5 px-3 text-right">COGS</th>
                      <th className="py-2.5 px-3 text-right">Gross Profit</th>
                      <th className="py-2.5 px-3 text-right">Paid</th>
                      <th className="py-2.5 px-3 text-right">Due</th>
                      <th className="py-2.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {pagedOrderRows.map((row) => {
                      const bMeta = formatBrandBadgeMeta(row.sellingBrand, subBrands, companySettings);
                      return (
                        <tr
                          key={row.ledgerId}
                          onClick={() => onOpenOrder?.(row.orderId)}
                          title={
                            row.isBelowCost
                              ? 'Negative margin: product sales revenue is lower than COGS'
                              : 'Click to open Order Detail'
                          }
                          className={`transition-colors ${onOpenOrder ? 'cursor-pointer' : ''} ${
                            row.isBelowCost
                              ? 'bg-rose-50/75 dark:bg-rose-950/30 hover:bg-rose-100/70 dark:hover:bg-rose-950/50'
                              : 'hover:bg-slate-50/75 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {formatFinDateLabel(row.date, numFmt)}
                          </td>
                          <td className="py-2 px-3 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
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
                          <td className="py-2 px-3 font-semibold text-slate-800 dark:text-slate-200">
                            {row.customerName}
                          </td>
                          <td className="py-2 px-3 text-right font-mono">{fmt(row.revenue)}</td>
                          <td className="py-2 px-3 text-right font-mono">{fmt(row.cogs)}</td>
                          <td
                            className={`py-2 px-3 text-right font-mono font-bold ${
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
                          <td className="py-2 px-3 text-right font-mono text-emerald-700 dark:text-emerald-400">
                            {fmt(row.paid)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-slate-600 dark:text-slate-300">
                            {fmt(row.due)}
                          </td>
                          <td className="py-2 px-3">
                            <Badge variant={row.status === 'Delivered' ? 'success' : 'info'} size="xs">
                              {row.status}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {(analytics.orderRows.length > PAGE_SIZE || ledgerHasMore) && (
              <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  Page {formatDigits(ordersPage + 1, numFmt)} of{' '}
                  {formatDigits(ordersTotalPages, numFmt)}
                  {ledgerHasMore ? ' · More sales entries in Firestore' : ''}
                </span>
                <div className="flex items-center gap-1.5">
                  {ledgerHasMore && (
                    <Button
                      variant="secondary"
                      size="xs"
                      isLoading={loadingMoreOrders}
                      onClick={() => void handleLoadMoreSales()}
                    >
                      Load More (+{PAGE_SIZE})
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={ordersPage <= 0}
                    onClick={() => setOrdersPage((p) => Math.max(0, p - 1))}
                    leftIcon={<ChevronLeft size={12} />}
                  >
                    Prev
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={ordersPage + 1 >= ordersTotalPages}
                    onClick={() => setOrdersPage((p) => Math.min(ordersTotalPages - 1, p + 1))}
                    rightIcon={<ChevronRight size={12} />}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </>
      ) : (
        /* ==========================================
         * SECONDARY VIEW: MANUAL BOUNDED BACKFILL DRY-RUN
         * ========================================== */
        <>
          {/* Bounded Manual Scan Controls (Zero reads until user clicks & confirms) */}
          <Card padding="sm">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end text-xs">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  From Date
                </label>
                <input
                  type="date"
                  value={bfFromDate}
                  onChange={(e) => setBfFromDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  To Date
                </label>
                <input
                  type="date"
                  value={bfToDate}
                  onChange={(e) => setBfToDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Max Docs / Collection
                </label>
                <select
                  value={bfMaxDocs}
                  onChange={(e) => setBfMaxDocs(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                >
                  <option value={25}>25/coll (~125 reads max)</option>
                  <option value={50}>50/coll (~250 reads max)</option>
                  <option value={100}>100/coll (~500 reads max)</option>
                  <option value={150}>150/coll (~750 reads max)</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {quotaConfig.killSwitches.financeBackfillScan ? (
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={bfLoading}
                    onClick={() => setBfScanConfirmOpen(true)}
                    leftIcon={<Play size={13} />}
                  >
                    Run Backfill Preview
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={quotaConfig.safeMode}
                    onClick={() => {
                      setKillSwitchEnabled('financeBackfillScan', true);
                      showToast('Backfill Scanner enabled for manual preview.', 'warning');
                    }}
                  >
                    Enable Backfill Scanner
                  </Button>
                )}
              </div>
            </div>
            {!bfLoadedOnce && (
              <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                Quota Protection: Backfill never scans automatically when switching tabs. Pick a bounded date window above and click &ldquo;Run Backfill Preview&rdquo; manually when needed.
              </p>
            )}
          </Card>
          {bfSuccessMsg && (
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{bfSuccessMsg}</span>
            </div>
          )}

          {bfErrorMsg && (
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              <AlertCircle size={14} className="shrink-0" />
              <span>{bfErrorMsg}</span>
            </div>
          )}

          {/* Compact Top Metrics */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card padding="sm">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Scan Window
              </div>
              <div className="mt-1 text-base font-mono font-bold text-slate-900 dark:text-white">
                Since {previewData?.fromDate || settings.openingDate || FINANCE_OPENING_DATE}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {previewData
                  ? `${previewData.scannedOrdersCount} orders · ${previewData.scannedInvoicesCount} invoices · ${previewData.scannedPreOrdersCount} POs`
                  : 'Scanning...'}
              </div>
            </Card>

            <Card padding="sm">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Unposted Sales &amp; Advances
              </div>
              <div className="mt-1 text-base font-mono font-bold text-amber-700 dark:text-[#E2C255]">
                {draftItems.length} item{draftItems.length === 1 ? '' : 's'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {orderDrafts.length} order{orderDrafts.length === 1 ? '' : 's'} · {advanceDrafts.length} PO advance{advanceDrafts.length === 1 ? '' : 's'}
              </div>
            </Card>

            <Card padding="sm">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Already Synced / Opening
              </div>
              <div className="mt-1 text-base font-mono font-bold text-emerald-700 dark:text-emerald-400">
                {previewData ? previewData.alreadyPostedCount + previewData.skippedOpeningAdvanceCount : 0}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {previewData?.skippedOpeningAdvanceCount || 0} covered by Opening (e.g. ৳600)
              </div>
            </Card>

            <Card padding="sm">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Auto-Posting Mode
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <Badge variant={settings.autoPosting.salesPayments ? 'success' : 'warning'} size="xs">
                  Sales {settings.autoPosting.salesPayments ? 'ON' : 'OFF'}
                </Badge>
                <Badge variant={settings.autoPosting.advances ? 'success' : 'warning'} size="xs">
                  Advances {settings.autoPosting.advances ? 'ON' : 'OFF'}
                </Badge>
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Recognition:{' '}
                <strong className="text-slate-800 dark:text-slate-200">
                  {settings.saleRecognitionPoint === 'delivered' ? 'On Delivered' : 'On Confirmation'}
                </strong>
              </div>
            </Card>
          </div>

          {/* Before -> After Account Balance Preview */}
          <Card
            header={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div className="flex items-center gap-2">
                  <Wallet size={15} className="text-[#D4AF37]" />
                  <div>
                    <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      Dry-Run Balance Impact Preview (Before → After)
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Read-only simulation based on checked rows below. Zero Firestore writes until you confirm.
                    </p>
                  </div>
                </div>
                <Badge variant="gold" size="xs">
                  DRY RUN · {selectedLedgerCount} ledger entr{selectedLedgerCount === 1 ? 'y' : 'ies'} ready
                </Badge>
              </div>
            }
            padding="md"
          >
            {bfLoading ? (
              <div className="text-xs text-slate-500 py-4">Computing account previews...</div>
            ) : balancePreviews.length === 0 ? (
              <div className="text-xs text-slate-500 py-2">
                No Finance accounts found yet. Confirm Opening Balances first.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {balancePreviews.map((bp) => {
                  const hasChange = Math.abs(bp.delta) > 0.001;
                  return (
                    <div
                      key={bp.accountId}
                      className={`p-3 rounded-xl border transition-colors ${
                        hasChange
                          ? 'border-[#D4AF37]/60 bg-amber-50/40 dark:bg-[#D4AF37]/10'
                          : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {bp.accountName}
                        </span>
                        {hasChange && (
                          <Badge variant={bp.delta >= 0 ? 'success' : 'danger'} size="xs">
                            {bp.delta >= 0 ? '+' : ''}
                            {formatBDTAmount(bp.delta, numFmt)}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-2 flex items-center gap-2 text-xs font-mono tabular-nums">
                        <span className="text-slate-500 dark:text-slate-400">
                          {formatBDTAmount(bp.beforeBalance, numFmt)}
                        </span>
                        <ArrowRight size={12} className="text-slate-400 shrink-0" />
                        <span
                          className={`font-bold ${
                            hasChange ? 'text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {formatBDTAmount(bp.afterBalance, numFmt)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Unposted Sales & Pre-Order Advances Table */}
          <Card
            header={
              <div className="flex flex-wrap items-center justify-between gap-3 w-full">
                <div className="flex items-center gap-2">
                  <ShoppingBag size={16} className="text-[#D4AF37]" />
                  <div>
                    <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      Backfill &amp; Manual Sync Queue ({draftItems.length})
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Review delivery charge splits and courier fees for orders &amp; pre-order advances since {previewData?.fromDate || FINANCE_OPENING_DATE}.
                    </p>
                  </div>
                </div>

                {draftItems.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => toggleAllSelected(selectedItems.length < draftItems.length)}
                    >
                      {selectedItems.length === draftItems.length ? 'Deselect All' : 'Select All'}
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={selectedItems.length === 0 || applying}
                      onClick={() => setConfirmOpen(true)}
                      leftIcon={<Play size={13} />}
                    >
                      Review &amp; Apply ({selectedItems.length})
                    </Button>
                  </div>
                )}
              </div>
            }
            padding="md"
          >
            {bfLoading ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Scanning Orders, Invoices, Pre-Orders, and Ledger...
              </div>
            ) : !bfLoadedOnce ? (
              <EmptyState
                icon={<Play size={26} className="text-[#D4AF37]" />}
                title="Manual Bounded Scan Ready"
                description="No Firestore documents were read yet. Use the date range and document cap above to preview missing sales or advance postings."
              />
            ) : draftItems.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 size={26} className="text-emerald-500" />}
                title="All Sales & Advances Are Synced"
                description={`Every qualifying order and pre-order advance since ${previewData?.fromDate || FINANCE_OPENING_DATE} already has deterministic entries in fin_ledger.`}
                action={
                  <Button variant="outline" size="sm" onClick={() => onNavigate('fin_transactions')}>
                    Inspect Transactions Ledger
                  </Button>
                }
              />
            ) : (
              <div className="space-y-3">
                {draftItems.map((item) => {
                  if (item.kind === 'order') {
                    const codAmount = roundMoney2(Math.max(0, item.invoiceTotal - item.amountPaid));
                    const isPrepaidExternal = item.deliveryType === 'external_courier' && codAmount === 0;
                    const activeAccounts = (previewData?.accountsBefore || []).filter((a) => a.active);
                    return (
                      <div
                        key={item.key}
                        className={`rounded-2xl border p-3.5 transition-all ${
                          item.selected
                            ? 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900/90'
                            : 'border-slate-200/70 dark:border-slate-800/70 bg-slate-50/50 dark:bg-slate-950/30 opacity-65'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              onChange={(e) => updateOrderDraft(item.key, { selected: e.target.checked })}
                              className="mt-1 w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                            />
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                                  Order #{item.orderId.slice(0, 8).toUpperCase()}
                                </span>
                                <Badge variant="gold" size="xs">{item.sellingBrand}</Badge>
                                <Badge variant={item.status === 'Delivered' ? 'success' : 'info'} size="xs">
                                  {item.status}
                                </Badge>
                                {item.invoiceNumber && (
                                  <Badge variant="neutral" size="xs">{item.invoiceNumber}</Badge>
                                )}
                                {item.isPreOrderConverted && (
                                  <Badge variant="warning" size="xs">Converted PO</Badge>
                                )}
                                {item.needsDeliveryReview && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                    <AlertTriangle size={10} />
                                    Delivery split ৳0 — review if delivery included
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-slate-600 dark:text-slate-300">
                                <span className="font-semibold text-slate-900 dark:text-white">{item.customerName}</span>
                                {' · '}
                                <span className="font-mono">{item.orderDate}</span>
                                {' · '}
                                <span>Method: {item.paymentMethod}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-4 text-right font-mono text-xs">
                            <div>
                              <div className="text-[10px] uppercase text-slate-400">Invoice Total</div>
                              <div className="font-bold text-slate-900 dark:text-white">
                                {formatBDTAmount(item.invoiceTotal, numFmt)}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase text-slate-400">Paid / Prepaid</div>
                              <div className="font-bold text-emerald-700 dark:text-emerald-400">
                                {formatBDTAmount(item.amountPaid, numFmt)}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase text-slate-400">COD Balance</div>
                              <div className="font-bold text-slate-700 dark:text-slate-200">
                                {formatBDTAmount(codAmount, numFmt)}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Editable Delivery Split & Courier Controls */}
                        <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end">
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                              Courier Mode
                            </label>
                            <select
                              value={item.courierId}
                              onChange={(e) => updateOrderDraft(item.key, { courierId: e.target.value })}
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                            >
                              {(previewData?.couriers || []).map((c: FinCourier) => (
                                <option key={c.id} value={c.id}>
                                  {c.name} ({c.deliveryType === 'own_delivery' ? 'Own' : 'Ext'})
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                              Product Revenue
                            </label>
                            <div className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800/70 text-xs font-mono font-bold text-slate-800 dark:text-slate-200">
                              {formatBDTAmount(item.productTotal, numFmt)}
                            </div>
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                              Delivery Billed (৳)
                            </label>
                            <NumberInput
                              value={item.deliveryChargeBilled}
                              onChange={(val) =>
                                updateOrderDraft(item.key, {
                                  deliveryChargeBilled: Math.max(0, Math.min(item.invoiceTotal, Number(val || 0))),
                                })
                              }
                              format={numFmt}
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                              Actual Courier Fee (৳)
                            </label>
                            <NumberInput
                              value={item.courierFeeActual}
                              disabled={item.deliveryType === 'own_delivery'}
                              onChange={(val) =>
                                updateOrderDraft(item.key, {
                                  courierFeeActual: Math.max(0, Number(val || 0)),
                                })
                              }
                              format={numFmt}
                            />
                          </div>

                          <div className="space-y-1">
                            {isPrepaidExternal ? (
                              <div className="flex flex-col gap-1">
                                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={item.payCourierFeeNow}
                                    onChange={(e) =>
                                      updateOrderDraft(item.key, { payCourierFeeNow: e.target.checked })
                                    }
                                    className="rounded border-slate-300"
                                  />
                                  <span>Pay courier fee now</span>
                                </label>
                                {item.payCourierFeeNow && (
                                  <select
                                    value={item.payCourierFeeAccountId}
                                    onChange={(e) =>
                                      updateOrderDraft(item.key, { payCourierFeeAccountId: e.target.value })
                                    }
                                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px] text-slate-900 dark:text-white"
                                  >
                                    {activeAccounts.map((a) => (
                                      <option key={a.id} value={a.id}>
                                        From: {a.name}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            ) : (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                                <Truck size={12} />
                                <span>
                                  {item.deliveryType === 'own_delivery'
                                    ? 'Own delivery (৳0 fee)'
                                    : `Courier remit: ${formatBDTAmount(Math.max(0, codAmount - item.courierFeeActual), numFmt)}`}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Proposed Ledger Entries Summary */}
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <Layers size={11} className="text-[#D4AF37]" />
                          <span>Will post {item.proposedEntries.length} ledger entr{item.proposedEntries.length === 1 ? 'y' : 'ies'}:</span>
                          {item.proposedEntries.map((pe) => (
                            <span
                              key={pe.id}
                              className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[10px]"
                            >
                              {pe.category} ({formatBDTAmount(pe.amount, numFmt)})
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  }

                  // Pre-order advance draft row
                  return (
                    <div
                      key={item.key}
                      className={`rounded-2xl border p-3.5 transition-all ${
                        item.selected
                          ? 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900/90'
                          : 'border-slate-200/70 dark:border-slate-800/70 bg-slate-50/50 dark:bg-slate-950/30 opacity-65'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            onChange={(e) => toggleAdvanceDraft(item.key, e.target.checked)}
                            className="w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                          />
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                                {item.preOrderNumber}
                              </span>
                              <Badge variant="gold" size="xs">{item.sellingBrand}</Badge>
                              <Badge variant={item.paymentType === 'refund' ? 'danger' : 'info'} size="xs">
                                Pre-Order {item.paymentType}
                              </Badge>
                            </div>
                            <div className="text-xs text-slate-600 dark:text-slate-300">
                              <span className="font-semibold text-slate-900 dark:text-white">{item.customerName}</span>
                              {' · '}
                              <span className="font-mono">{item.paymentDate}</span>
                              {' · '}
                              <span>{item.method}</span>
                            </div>
                          </div>
                        </div>

                        <div className="text-right font-mono text-xs">
                          <div className="text-[10px] uppercase text-slate-400">
                            {item.paymentType === 'refund' ? 'Refund Out' : 'Advance In'}
                          </div>
                          <div
                            className={`font-bold ${
                              item.paymentType === 'refund'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {item.paymentType === 'refund' ? '-' : '+'}
                            {formatBDTAmount(item.amount, numFmt)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Explicit Confirmation Modal before Apply */}
          <Modal
            isOpen={confirmOpen}
            onClose={() => !applying && setConfirmOpen(false)}
            title="Confirm Backfill Posting to fin_ledger"
            subtitle={`This will atomically append ${selectedLedgerCount} double-entry ledger doc(s) using deterministic IDs.`}
            size="md"
          >
            <div className="space-y-4 text-xs">
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <ShieldCheck size={16} className="shrink-0 mt-0.5" />
                <div>
                  <strong>Append-Only Safety:</strong> Deterministic IDs (<span className="font-mono">ord_*</span>, <span className="font-mono">po_*</span>) prevent duplicate posting even if clicked twice.
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-[10px] uppercase font-bold text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Account</th>
                      <th className="py-2 px-3 text-right">Before</th>
                      <th className="py-2 px-3 text-right">Change</th>
                      <th className="py-2 px-3 text-right">After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                    {(nonZeroPreviews.length > 0 ? nonZeroPreviews : balancePreviews).map((bp) => (
                      <tr key={bp.accountId}>
                        <td className="py-2 px-3 font-sans font-semibold text-slate-900 dark:text-white">
                          {bp.accountName}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-500">
                          {formatBDTAmount(bp.beforeBalance, numFmt)}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-bold ${
                            bp.delta > 0
                              ? 'text-emerald-600'
                              : bp.delta < 0
                              ? 'text-rose-600'
                              : 'text-slate-400'
                          }`}
                        >
                          {bp.delta >= 0 ? '+' : ''}
                          {formatBDTAmount(bp.delta, numFmt)}
                        </td>
                        <td className="py-2 px-3 text-right font-bold text-slate-900 dark:text-white">
                          {formatBDTAmount(bp.afterBalance, numFmt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
                <Button variant="ghost" size="sm" disabled={applying} onClick={() => setConfirmOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" isLoading={applying} onClick={() => void handleApplyBackfill()}>
                  Confirm &amp; Post {selectedLedgerCount} Entr{selectedLedgerCount === 1 ? 'y' : 'ies'}
                </Button>
              </div>
            </div>
          </Modal>
        </>
      )}

      {/* Confirmation Before Running Bounded Backfill Scan */}
      <Modal
        isOpen={bfScanConfirmOpen}
        onClose={() => !bfLoading && setBfScanConfirmOpen(false)}
        title="Confirm Bounded Backfill Scan"
        subtitle="Explicit read-budget confirmation to protect Firestore daily quota."
        size="sm"
      >
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200">
            This bounded scan will read up to <strong>~{bfMaxDocs * 5}</strong> documents (max{' '}
            {bfMaxDocs} each across orders, invoices, preOrders, payments &amp; fin_ledger) for{' '}
            <span className="font-mono">{bfFromDate}</span> to{' '}
            <span className="font-mono">{bfToDate}</span>. Continue?
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setBfScanConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={bfLoading}
              onClick={() => void loadBackfillPreview(false)}
            >
              Continue Scan
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default FinanceSalesCollectionView;
