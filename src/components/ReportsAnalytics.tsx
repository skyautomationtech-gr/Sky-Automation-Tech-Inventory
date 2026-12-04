import React, { useState, useEffect, useMemo } from 'react';
import {
  BarChart3,
  DollarSign,
  Calendar,
  Download,
  Printer,
  PieChart as PieIcon,
  Layers,
  Award,
  ShieldAlert,
  Filter,
  FileSpreadsheet,
} from 'lucide-react';
import {
  Order,
  Expense,
  Income,
  Product,
  PreOrder,
  CompanyLoss,
  OtherReceivable,
  AccountingPosting,
  AccountingAllocationSettings,
  UserProfile,
  SubBrand,
  CompanySettings,
} from '../types';
import {
  DEFAULT_ACCOUNTING_ALLOCATION,
  getAccountingAllocationSettings,
  getCompanyLosses,
  getExpenses,
  getIncomes,
  getOrders,
  getOtherReceivables,
  getProducts,
} from '../firebase/db';
import { getPreOrderAccountingPostings, getPreOrdersList } from '../firebase/preOrderDb';
import {
  SHARED_ACCOUNTING_TAG,
  PARENT_COMPANY_NAME,
  getSellingSubBrands,
  formatBrandBadgeMeta,
  isLegacySatCode,
  matchesGlobalBrandFilter,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import { SubBrandBadge } from './PreOrders/PreOrderStatusBadge';
import {
  resolveVariantByOrderItem,
  resolveVariantCostPrice,
} from '../utils/productVariants';
import {
  classifyAccountingBrand,
  computePerBrandAccountingReport,
  UNASSIGNED_LEGACY_TAG,
} from '../utils/brandAccounting';
import { sanitizeClonedDomForHtml2Canvas } from '../utils/html2canvasColorSanitize';
import {
  getDhakaDayEndMs,
  getDhakaDayRange,
  getDhakaDayStartMs,
  getDhakaIsoDate,
  getDhakaLastMonthRange,
  getDhakaMonthRange,
  getDhakaWeekRange,
  getDhakaYearRange,
} from '../utils/dhakaDate';
import { useToast } from '../design-system';

interface ReportsAnalyticsProps {
  user: UserProfile | null;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

function sanitizeExcelCell(raw: unknown, isNumeric?: boolean): string | number {
  if (raw === null || raw === undefined || raw === '') return isNumeric ? 0 : '';
  if (isNumeric) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  const str = String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export default function ReportsAnalytics({
  user,
  subBrands,
  companySettings,
  globalBrandFilter,
}: ReportsAnalyticsProps) {
  const { showToast } = useToast();

  const [orders, setOrders] = useState<Order[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [incomes, setIncomes] = useState<Income[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [losses, setLosses] = useState<CompanyLoss[]>([]);
  const [otherReceivables, setOtherReceivables] = useState<OtherReceivable[]>([]);
  const [preOrders, setPreOrders] = useState<PreOrder[]>([]);
  const [poPostings, setPoPostings] = useState<AccountingPosting[]>([]);
  const [allocationSettings, setAllocationSettings] = useState<AccountingAllocationSettings>(
    DEFAULT_ACCOUNTING_ALLOCATION
  );
  const [loading, setLoading] = useState(true);
  const [exportingType, setExportingType] = useState<'xlsx' | 'pdf' | null>(null);

  const sellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );

  // Filters
  const [activeReportTab, setActiveReportTab] = useState<
    'sales' | 'profit_loss' | 'products_rank' | 'subbrand_comp' | 'channels'
  >('sales');
  const [dateRangeType, setDateRangeType] = useState<
    'today' | 'this_week' | 'this_month' | 'last_month' | 'this_year' | 'custom'
  >('this_month');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [subBrandFilter, setSubBrandFilter] = useState<string>(globalBrandFilter || 'ALL');
  const [filterLossMakingOnly, setFilterLossMakingOnly] = useState(false);

  useEffect(() => {
    setSubBrandFilter(globalBrandFilter || 'ALL');
  }, [globalBrandFilter]);

  const isSuperAdmin = user?.role === 'superadmin';
  const canViewFinancials = isSuperAdmin;

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [
        oList,
        eList,
        incList,
        pList,
        lossList,
        recList,
        poList,
        postList,
        allocData,
      ] = await Promise.all([
        getOrders(),
        getExpenses(),
        getIncomes(),
        getProducts(),
        getCompanyLosses(),
        getOtherReceivables(),
        getPreOrdersList(400).catch(() => [] as PreOrder[]),
        getPreOrderAccountingPostings(undefined, 500).catch(() => [] as AccountingPosting[]),
        getAccountingAllocationSettings(),
      ]);
      setOrders(oList || []);
      setExpenses(eList || []);
      setIncomes(incList || []);
      setProducts(pList || []);
      setLosses(lossList || []);
      setOtherReceivables(recList || []);
      setPreOrders(Array.isArray(poList) ? poList : []);
      setPoPostings(Array.isArray(postList) ? postList : []);
      if (allocData) setAllocationSettings(allocData);
    } catch (err) {
      console.error('Failed to load reports data:', err);
    } finally {
      setLoading(false);
    }
  };

  // Start & end timestamps (Asia/Dhaka)
  const { rangeStartTs, rangeEndTs } = useMemo(() => {
    if (dateRangeType === 'today') {
      const r = getDhakaDayRange();
      return { rangeStartTs: r.startMs, rangeEndTs: r.endMs };
    }
    if (dateRangeType === 'this_week') {
      const r = getDhakaWeekRange();
      return { rangeStartTs: r.startMs, rangeEndTs: r.endMs };
    }
    if (dateRangeType === 'this_month') {
      const r = getDhakaMonthRange();
      return { rangeStartTs: r.startMs, rangeEndTs: r.endMs };
    }
    if (dateRangeType === 'last_month') {
      const r = getDhakaLastMonthRange();
      return { rangeStartTs: r.startMs, rangeEndTs: r.endMs };
    }
    if (dateRangeType === 'this_year') {
      const r = getDhakaYearRange();
      return { rangeStartTs: r.startMs, rangeEndTs: r.endMs };
    }
    if (dateRangeType === 'custom' && startDate && endDate) {
      return {
        rangeStartTs: getDhakaDayStartMs(startDate),
        rangeEndTs: getDhakaDayEndMs(endDate),
      };
    }
    const r = getDhakaMonthRange();
    return { rangeStartTs: r.startMs, rangeEndTs: r.endMs };
  }, [dateRangeType, startDate, endDate]);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => map.set(p.id, p));
    return map;
  }, [products]);

  const resolveLineUnitCost = (item: Order['items'][number]): number => {
    if (
      item.costPrice !== undefined &&
      item.costPrice !== null &&
      !Number.isNaN(Number(item.costPrice)) &&
      Number(item.costPrice) > 0
    ) {
      return Number(item.costPrice);
    }
    const prod = productMap.get(item.productId);
    if (!prod) return 0;
    const variant = resolveVariantByOrderItem(prod, item.variantId);
    const resolved = resolveVariantCostPrice(prod, variant);
    if (resolved > 0) return resolved;
    return Number((prod as any).purchasePrice) || 0;
  };

  const matchesSelectedBrand = React.useCallback(
    (rawSubBrand?: string | null): boolean => {
      const f = (subBrandFilter || 'ALL').trim();
      if (!f || f === 'ALL') return true;
      const classified = classifyAccountingBrand(rawSubBrand, sellingSubBrands, companySettings);
      if (f === UNASSIGNED_LEGACY_TAG) {
        return classified === UNASSIGNED_LEGACY_TAG;
      }
      if (f === 'LEGACY_SAT' || f === 'SAT') {
        return isLegacySatCode(rawSubBrand);
      }
      if (f === 'SHARED' || f === SHARED_ACCOUNTING_TAG) {
        return classified === SHARED_ACCOUNTING_TAG;
      }
      return classified === normalizeSubBrandCode(f) || matchesGlobalBrandFilter(rawSubBrand, f);
    },
    [subBrandFilter, sellingSubBrands, companySettings]
  );

  // Filter Orders
  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      const inDate = o.createdAt >= rangeStartTs && o.createdAt <= rangeEndTs;
      const inSubBrand = matchesSelectedBrand(o.subBrand);
      if (!inDate || !inSubBrand) return false;

      if (filterLossMakingOnly) {
        let totalCost = 0;
        (o.items || []).forEach((it) => {
          totalCost += resolveLineUnitCost(it) * (Number(it.qty) || 1);
        });
        const profit = (Number(o.totalAmount) || 0) - totalCost;
        if (profit >= 0) return false;
      }

      return true;
    });
  }, [orders, rangeStartTs, rangeEndTs, matchesSelectedBrand, filterLossMakingOnly, productMap]);

  // Unified Per-Brand Accounting Report
  const brandReport = useMemo(
    () =>
      computePerBrandAccountingReport({
        orders,
        preOrders,
        products,
        expenses,
        incomes,
        losses,
        otherReceivables,
        poPostings,
        sellingBrands: sellingSubBrands,
        companySettings,
        allocationSettings,
        startMs: rangeStartTs,
        endMs: rangeEndTs,
      }),
    [
      orders,
      preOrders,
      products,
      expenses,
      incomes,
      losses,
      otherReceivables,
      poPostings,
      sellingSubBrands,
      companySettings,
      allocationSettings,
      rangeStartTs,
      rangeEndTs,
    ]
  );

  // Selected Brand P&L Row (if filtering single brand / shared / unassigned)
  const scopedPnlRow = useMemo(() => {
    if (!subBrandFilter || subBrandFilter === 'ALL') return null;
    if (subBrandFilter === 'SHARED' || subBrandFilter === SHARED_ACCOUNTING_TAG) {
      return brandReport.sharedRow;
    }
    if (subBrandFilter === UNASSIGNED_LEGACY_TAG || subBrandFilter === 'LEGACY_SAT' || subBrandFilter === 'SAT') {
      return brandReport.unassignedRow;
    }
    const norm = normalizeSubBrandCode(subBrandFilter);
    return brandReport.brandRows.find((r) => r.code === norm) || null;
  }, [subBrandFilter, brandReport]);

  // Sales KPIs
  const totalSalesRevenue = useMemo(() => {
    return filteredOrders
      .filter((o) => o.status !== 'Returned/Cancelled')
      .reduce((sum, o) => sum + (o.totalAmount || 0), 0);
  }, [filteredOrders]);

  const totalDeliveredOrders = useMemo(
    () => filteredOrders.filter((o) => o.status === 'Delivered').length,
    [filteredOrders]
  );

  // Product Rankings (respecting brand filter on product or sold orders)
  const productSalesMap = useMemo(() => {
    const map = new Map<string, { qty: number; revenue: number; name: string; sku: string; stock: number; subBrand: string }>();

    products
      .filter((p) => !p.archived && matchesSelectedBrand(p.subBrand))
      .forEach((p) => {
        const totalStock = p.variants?.reduce((s, v) => s + v.stock, 0) || 0;
        map.set(p.id, {
          qty: 0,
          revenue: 0,
          name: p.name,
          sku: p.sku,
          stock: totalStock,
          subBrand: p.subBrand || '',
        });
      });

    filteredOrders
      .filter((o) => o.status !== 'Returned/Cancelled')
      .forEach((o) => {
        o.items.forEach((item) => {
          const existing = map.get(item.productId);
          if (existing) {
            existing.qty += item.qty;
            existing.revenue += item.qty * item.unitPrice;
          } else {
            map.set(item.productId, {
              qty: item.qty,
              revenue: item.qty * item.unitPrice,
              name: item.productName,
              sku: 'N/A',
              stock: 0,
              subBrand: o.subBrand || '',
            });
          }
        });
      });

    return Array.from(map.values());
  }, [products, filteredOrders, matchesSelectedBrand]);

  const bestSellingProducts = useMemo(
    () => [...productSalesMap].sort((a, b) => b.qty - a.qty),
    [productSalesMap]
  );

  // Top 3 products per brand for Sub-Brand Matrix
  const topProductsByBrand = useMemo(() => {
    const byBrand = new Map<string, Array<{ name: string; qty: number; revenue: number }>>();
    const accum = new Map<string, Map<string, { name: string; qty: number; revenue: number }>>();

    orders
      .filter((o) => o.createdAt >= rangeStartTs && o.createdAt <= rangeEndTs && o.status !== 'Returned/Cancelled')
      .forEach((o) => {
        const bKey = classifyAccountingBrand(o.subBrand, sellingSubBrands, companySettings);
        if (!accum.has(bKey)) accum.set(bKey, new Map());
        const pMap = accum.get(bKey)!;
        (o.items || []).forEach((it) => {
          const idKey = it.productId || it.productName;
          const prev = pMap.get(idKey);
          if (prev) {
            prev.qty += Number(it.qty) || 1;
            prev.revenue += (Number(it.qty) || 1) * (Number(it.unitPrice) || 0);
          } else {
            pMap.set(idKey, {
              name: it.productName || 'Item',
              qty: Number(it.qty) || 1,
              revenue: (Number(it.qty) || 1) * (Number(it.unitPrice) || 0),
            });
          }
        });
      });

    accum.forEach((pMap, bKey) => {
      byBrand.set(
        bKey,
        Array.from(pMap.values())
          .sort((a, b) => b.revenue - a.revenue)
          .slice(0, 3)
      );
    });
    return byBrand;
  }, [orders, rangeStartTs, rangeEndTs, sellingSubBrands, companySettings]);

  // Sales Channels Breakdown
  const channelBreakdown = useMemo(() => {
    const channels: Record<string, { count: number; revenue: number }> = {};
    filteredOrders.forEach((o) => {
      const ch = o.salesChannel || 'Direct/WhatsApp';
      if (!channels[ch]) channels[ch] = { count: 0, revenue: 0 };
      channels[ch].count += 1;
      if (o.status !== 'Returned/Cancelled') {
        channels[ch].revenue += o.totalAmount;
      }
    });
    return Object.entries(channels).map(([name, data]) => ({ name, ...data }));
  }, [filteredOrders]);

  const activeFilterLabel = useMemo(() => {
    if (!subBrandFilter || subBrandFilter === 'ALL') return 'All Brands (Consolidated)';
    if (subBrandFilter === 'SHARED' || subBrandFilter === SHARED_ACCOUNTING_TAG) {
      return `Shared (${PARENT_COMPANY_NAME})`;
    }
    if (subBrandFilter === UNASSIGNED_LEGACY_TAG) return 'Unassigned (Legacy)';
    return formatBrandBadgeMeta(subBrandFilter, subBrands, companySettings).label;
  }, [subBrandFilter, subBrands, companySettings]);

  // Build tabular rows & headers for current report tab (shared by CSV, Excel, PDF)
  const buildCurrentTabExportData = () => {
    if (activeReportTab === 'sales') {
      return {
        title: 'Sales & Revenue Report',
        headers: ['Order ID', 'Date', 'Customer Name', 'Sub-Brand', 'Channel', 'Total Amount (BDT)', 'Status'],
        numericCols: [false, false, false, false, false, true, false],
        rows: filteredOrders.map((o) => [
          `#${o.id.slice(-6).toUpperCase()}`,
          getDhakaIsoDate(o.createdAt),
          o.customerName || 'Guest',
          formatBrandBadgeMeta(o.subBrand, subBrands, companySettings).label,
          o.salesChannel || 'Direct',
          Number(o.totalAmount || 0),
          o.status,
        ]),
      };
    }

    if (activeReportTab === 'products_rank') {
      return {
        title: 'Product Sales Rankings Report',
        headers: ['Rank', 'Product Name', 'SKU', 'Units Sold', 'Revenue (BDT)', 'Current Stock'],
        numericCols: [true, false, false, true, true, true],
        rows: bestSellingProducts.map((p, i) => [
          i + 1,
          p.name,
          p.sku,
          p.qty,
          p.revenue,
          p.stock,
        ]),
      };
    }

    if (activeReportTab === 'channels') {
      return {
        title: 'Sales Channels Breakdown',
        headers: ['Sales Channel', 'Total Orders', 'Revenue Generated (BDT)'],
        numericCols: [false, true, true],
        rows: channelBreakdown.map((c) => [c.name, c.count, c.revenue]),
      };
    }

    if (activeReportTab === 'profit_loss') {
      const target = scopedPnlRow;
      if (target) {
        return {
          title: `Profit & Loss Statement — ${target.label} (${target.code})`,
          headers: ['Line Item', 'Amount (BDT)'],
          numericCols: [false, true],
          rows: [
            ['Sales Revenue', target.salesRevenue],
            ['Other & Manual Income', target.manualIncome + target.preOrderOtherIncome],
            ['Total Brand Revenue', target.totalRevenue],
            ['Cost of Goods Sold (COGS)', -target.cogs],
            ['Gross Profit', target.grossProfit],
            ['Direct Expenses', -target.directExpenses],
            ['Direct Losses', -target.directLosses],
            ['Profit Before Shared Allocation', target.profitBeforeAllocation],
            ['Allocated Shared Overhead', -target.allocatedSharedTotal],
            ['Net Profit After Allocation', target.netProfitAfterAllocation],
          ],
        };
      }
      const c = brandReport.consolidated;
      return {
        title: 'Consolidated Profit & Loss Statement',
        headers: ['Line Item', 'Amount (BDT)'],
        numericCols: [false, true],
        rows: [
          ['Sales Revenue', c.salesRevenue],
          ['Other & Manual Income', c.manualIncome + c.preOrderOtherIncome],
          ['Total Revenue', c.totalRevenue],
          ['Cost of Goods Sold (COGS)', -c.cogs],
          ['Gross Profit', c.grossProfit],
          ['Direct Brand Expenses', -c.directExpenses],
          ['Shared Overhead Expenses', -c.sharedExpensesTotal],
          ['Unassigned Legacy Expenses', -c.unassignedExpensesTotal],
          ['Company Losses', -c.totalLosses],
          ['Consolidated Net Operating Profit', c.netProfit],
        ],
      };
    }

    // subbrand_comp Matrix
    const matrixRows = [...brandReport.brandRows, brandReport.sharedRow, brandReport.unassignedRow].map(
      (r) => [
        `${r.label} (${r.code})`,
        r.ordersCount,
        r.salesRevenue,
        r.manualIncome + r.preOrderOtherIncome,
        r.cogs,
        r.grossProfit,
        r.directExpenses + r.directLosses,
        r.profitBeforeAllocation,
        r.allocatedSharedTotal,
        r.netProfitAfterAllocation,
        r.customerDueReceivables,
        r.warehouseInventoryValue,
        r.inventoryInTransit,
      ]
    );
    const con = brandReport.consolidated;
    matrixRows.push([
      'CONSOLIDATED TOTAL',
      con.ordersCount,
      con.salesRevenue,
      con.manualIncome + con.preOrderOtherIncome,
      con.cogs,
      con.grossProfit,
      con.totalExpenses + con.totalLosses,
      con.netProfitBeforeAllocation,
      0,
      con.netProfit,
      con.customerDueReceivables,
      con.warehouseInventoryValue,
      con.inventoryInTransit,
    ]);
    return {
      title: 'Per-Brand Accounting & P&L Comparison Matrix',
      headers: [
        'Brand',
        'Orders',
        'Sales Rev',
        'Other Inc',
        'COGS',
        'Gross Profit',
        'Direct Exp+Loss',
        'Before Shared',
        'Alloc. Shared',
        'Net After Alloc',
        'Due Recv',
        'Stock Val',
        'In-Transit',
      ],
      numericCols: [false, true, true, true, true, true, true, true, true, true, true, true, true],
      rows: matrixRows,
    };
  };

  // CSV Export
  const handleExportCSV = () => {
    const expData = buildCurrentTabExportData();
    const lines = [
      expData.headers.join(','),
      ...expData.rows.map((row) =>
        row
          .map((cell, idx) =>
            expData.numericCols[idx]
              ? Number(cell || 0)
              : `"${String(cell ?? '').replace(/"/g, '""')}"`
          )
          .join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `report_${activeReportTab}_${getDhakaIsoDate()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Excel (.xlsx) Export
  const handleExportExcel = async () => {
    setExportingType('xlsx');
    try {
      const expData = buildCurrentTabExportData();
      const XLSX = await import('xlsx');
      const aoa: Array<Array<string | number>> = [
        [expData.title],
        [`Scope: ${activeFilterLabel} | Period: ${dateRangeType} | Generated: ${getDhakaIsoDate()}`],
        [],
        expData.headers,
        ...expData.rows.map((row) =>
          row.map((cell, idx) => sanitizeExcelCell(cell, expData.numericCols[idx]))
        ),
      ];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = expData.headers.map((h) => ({ wch: Math.max(14, h.length + 4) }));
      (ws as any)['!views'] = [{ state: 'frozen', ySplit: 4 }];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, expData.title.slice(0, 30));
      XLSX.writeFile(wb, `report_${activeReportTab}_${getDhakaIsoDate()}.xlsx`);
      showToast('Excel report exported.', 'success');
    } catch (err: any) {
      showToast(`Excel export failed: ${err?.message || err}`, 'error');
    } finally {
      setExportingType(null);
    }
  };

  // Crisp B&W Hex-Only PDF Export (zero oklch CSS variables)
  const handleExportPdf = async () => {
    setExportingType('pdf');
    const expData = buildCurrentTabExportData();
    const isLandscape = expData.headers.length > 6;
    const orientation = isLandscape ? 'landscape' : 'portrait';
    const rowsPerPage = isLandscape ? 18 : 26;
    const totalPages = Math.max(1, Math.ceil(expData.rows.length / rowsPerPage));
    const pageWidthPx = isLandscape ? 1120 : 790;
    const pageHeightPx = isLandscape ? 790 : 1120;

    let host: HTMLDivElement | null = null;
    try {
      const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
        import('html2canvas'),
        import('jspdf'),
      ]);
      const pdf = new jsPDF({ orientation, unit: 'pt', format: 'a4', compress: true });

      host = document.createElement('div');
      host.style.position = 'fixed';
      host.style.left = '-99999px';
      host.style.top = '0';
      host.style.backgroundColor = '#ffffff';
      host.style.color = '#000000';
      document.body.appendChild(host);

      for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
        const start = pageIdx * rowsPerPage;
        const slice = expData.rows.slice(start, start + rowsPerPage);

        const pageEl = document.createElement('div');
        pageEl.style.width = `${pageWidthPx}px`;
        pageEl.style.minHeight = `${pageHeightPx}px`;
        pageEl.style.padding = '28px 30px 24px 30px';
        pageEl.style.boxSizing = 'border-box';
        pageEl.style.backgroundColor = '#ffffff';
        pageEl.style.color = '#000000';
        pageEl.style.fontFamily = 'Arial, Helvetica, sans-serif';
        pageEl.style.display = 'flex';
        pageEl.style.flexDirection = 'column';
        pageEl.style.justifyContent = 'space-between';

        const ths = expData.headers
          .map(
            (h, idx) =>
              `<th style="padding:6px;border-top:1px solid #000000;border-bottom:2px solid #000000;background:#f3f4f6;color:#000000;font-size:10px;font-weight:700;text-align:${
                expData.numericCols[idx] ? 'right' : 'left'
              };white-space:nowrap;">${escHtml(h)}</th>`
          )
          .join('');

        const trs =
          slice.length === 0
            ? `<tr><td colspan="${expData.headers.length}" style="padding:20px;text-align:center;font-size:11px;color:#333333;">No rows match current filter.</td></tr>`
            : slice
                .map(
                  (row, rIdx) =>
                    `<tr style="background:${rIdx % 2 === 1 ? '#f9fafb' : '#ffffff'};">${row
                      .map((cell, cIdx) => {
                        const display = expData.numericCols[cIdx]
                          ? Number(cell || 0).toLocaleString()
                          : String(cell ?? '—');
                        return `<td style="padding:5px 6px;border-bottom:1px solid #d1d5db;color:#000000;font-size:10px;text-align:${
                          expData.numericCols[cIdx] ? 'right' : 'left'
                        };">${escHtml(display)}</td>`;
                      })
                      .join('')}</tr>`
                )
                .join('');

        pageEl.innerHTML = `
          <div>
            <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #000000;padding-bottom:8px;margin-bottom:12px;">
              <div>
                <div style="font-size:16px;font-weight:700;color:#000000;">${escHtml(expData.title)}</div>
                <div style="font-size:10px;color:#111111;margin-top:2px;">Scope: ${escHtml(
                  activeFilterLabel
                )} &nbsp;|&nbsp; Range: ${escHtml(dateRangeType)}</div>
              </div>
              <div style="text-align:right;font-size:10px;color:#111111;">
                <div style="font-weight:700;">${escHtml(PARENT_COMPANY_NAME)}</div>
                <div>Date: ${escHtml(getDhakaIsoDate())}</div>
              </div>
            </div>
            <table style="width:100%;border-collapse:collapse;">
              <thead><tr>${ths}</tr></thead>
              <tbody>${trs}</tbody>
            </table>
          </div>
          <div style="display:flex;justify-content:space-between;border-top:1px solid #9ca3af;padding-top:6px;margin-top:10px;font-size:9px;color:#333333;">
            <span>Consolidated Reconciliation Diff: ৳${brandReport.consolidated.reconciliationDiff.toFixed(2)}</span>
            <span>Page ${pageIdx + 1} of ${totalPages}</span>
          </div>
        `;

        host.innerHTML = '';
        host.appendChild(pageEl);

        const canvas = await html2canvas(pageEl, {
          scale: 2,
          backgroundColor: '#ffffff',
          useCORS: true,
          logging: false,
          onclone: (clonedDoc) => sanitizeClonedDomForHtml2Canvas(clonedDoc),
        });
        const imgData = canvas.toDataURL('image/jpeg', 0.92);
        const w = pdf.internal.pageSize.getWidth();
        const h = pdf.internal.pageSize.getHeight();
        if (pageIdx > 0) pdf.addPage(undefined, orientation);
        pdf.addImage(imgData, 'JPEG', 0, 0, w, h, undefined, 'FAST');
      }

      pdf.save(`report_${activeReportTab}_${getDhakaIsoDate()}.pdf`);
      showToast('PDF report exported.', 'success');
    } catch (err: any) {
      showToast(`PDF export failed: ${err?.message || err}`, 'error');
    } finally {
      if (host && host.parentNode) host.parentNode.removeChild(host);
      setExportingType(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-gold-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Compiling Analytics Data...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 w-full max-w-[1920px] mx-auto pb-10">
      {/* Pinned Desktop Filter & Export Bar */}
      <div className="sticky top-16 z-30 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-xl border border-slate-200/60 dark:border-slate-700">
            <Calendar size={14} className="text-gold-500" />
            <select
              value={dateRangeType}
              onChange={(e: any) => setDateRangeType(e.target.value)}
              className="bg-transparent font-semibold text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="today">Today</option>
              <option value="this_week">This Week</option>
              <option value="this_month">This Month</option>
              <option value="last_month">Last Month</option>
              <option value="this_year">This Year</option>
              <option value="custom">Custom Range</option>
            </select>
          </div>

          {dateRangeType === 'custom' && (
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs focus:outline-none"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs focus:outline-none"
              />
            </div>
          )}

          {/* Brand Filter */}
          <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-xl border border-slate-200/60 dark:border-slate-700">
            <Filter size={14} className="text-gold-500" />
            <select
              value={subBrandFilter}
              onChange={(e) => setSubBrandFilter(e.target.value)}
              className="bg-transparent font-semibold text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="ALL">All Brands (Consolidated)</option>
              <option value={SHARED_ACCOUNTING_TAG}>Shared ({PARENT_COMPANY_NAME})</option>
              {sellingSubBrands.map((sb) => (
                <option key={sb.shortCode} value={sb.shortCode}>
                  {sb.name} ({sb.shortCode})
                </option>
              ))}
              <option value={UNASSIGNED_LEGACY_TAG}>Unassigned (Legacy)</option>
              <option value="LEGACY_SAT">Legacy (SAT)</option>
            </select>
          </div>

          <button
            onClick={() => setFilterLossMakingOnly(!filterLossMakingOnly)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
              filterLossMakingOnly
                ? 'bg-rose-500 text-white shadow-xs'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <ShieldAlert size={14} />
            Loss-Making Orders Only
          </button>
        </div>

        {/* Export Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={exportingType !== null}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-colors cursor-pointer disabled:opacity-50"
          >
            <FileSpreadsheet size={14} />
            {exportingType === 'xlsx' ? 'Exporting...' : 'Excel (.xlsx)'}
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={exportingType !== null}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-black text-white shadow-xs transition-colors cursor-pointer disabled:opacity-50"
          >
            <Download size={14} />
            {exportingType === 'pdf' ? 'Rendering...' : 'PDF (B&W)'}
          </button>
          <button
            type="button"
            onClick={handleExportCSV}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 cursor-pointer"
          >
            CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 cursor-pointer"
          >
            <Printer size={14} />
            Print
          </button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex items-center gap-2 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-2xl w-fit overflow-x-auto border border-slate-200/60 dark:border-slate-700">
        <button
          onClick={() => setActiveReportTab('sales')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl transition-all whitespace-nowrap cursor-pointer ${
            activeReportTab === 'sales'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200/80 dark:border-slate-700'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <BarChart3 size={15} />
          Sales &amp; Revenue
        </button>
        {canViewFinancials && (
          <button
            onClick={() => setActiveReportTab('profit_loss')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl transition-all whitespace-nowrap cursor-pointer ${
              activeReportTab === 'profit_loss'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200/80 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <DollarSign size={15} />
            Profit &amp; Loss (P&amp;L)
          </button>
        )}
        <button
          onClick={() => setActiveReportTab('products_rank')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl transition-all whitespace-nowrap cursor-pointer ${
            activeReportTab === 'products_rank'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200/80 dark:border-slate-700'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Award size={15} />
          Product Ranks
        </button>
        <button
          onClick={() => setActiveReportTab('subbrand_comp')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl transition-all whitespace-nowrap cursor-pointer ${
            activeReportTab === 'subbrand_comp'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200/80 dark:border-slate-700'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Layers size={15} />
          Brand Comparison Matrix
        </button>
        <button
          onClick={() => setActiveReportTab('channels')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl transition-all whitespace-nowrap cursor-pointer ${
            activeReportTab === 'channels'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200/80 dark:border-slate-700'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <PieIcon size={15} />
          Sales Channels
        </button>
      </div>

      {/* Main Analytics Container */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm min-h-[500px]">
        {/* Tab 1: Sales & Revenue */}
        {activeReportTab === 'sales' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
                <span className="text-xs text-slate-500 dark:text-slate-400">Total Revenue ({activeFilterLabel})</span>
                <div className="text-xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                  ৳ {totalSalesRevenue.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
                <span className="text-xs text-slate-500 dark:text-slate-400">Delivered Orders</span>
                <div className="text-xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                  {totalDeliveredOrders} / {filteredOrders.length}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
                <span className="text-xs text-slate-500 dark:text-slate-400">Average Order Value</span>
                <div className="text-xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                  ৳{' '}
                  {filteredOrders.length > 0
                    ? Math.round(totalSalesRevenue / filteredOrders.length).toLocaleString()
                    : 0}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                    <th className="pb-3 pl-2">Order ID</th>
                    <th className="pb-3">Date</th>
                    <th className="pb-3">Customer</th>
                    <th className="pb-3">Sub-Brand</th>
                    <th className="pb-3">Channel</th>
                    <th className="pb-3 text-right">Amount</th>
                    <th className="pb-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredOrders.map((o) => (
                    <tr key={o.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 pl-2 font-mono font-bold text-slate-900 dark:text-white">
                        #{o.id.slice(-6).toUpperCase()}
                      </td>
                      <td className="py-3 text-slate-600 dark:text-slate-400">
                        {getDhakaIsoDate(o.createdAt)}
                      </td>
                      <td className="py-3 font-medium text-slate-800 dark:text-slate-200">
                        {o.customerName}
                      </td>
                      <td className="py-3">
                        <SubBrandBadge subBrand={o.subBrand} subBrands={subBrands} />
                      </td>
                      <td className="py-3 text-slate-500">{o.salesChannel || 'Direct'}</td>
                      <td className="py-3 text-right font-bold text-slate-900 dark:text-white tabular-nums">
                        ৳ {o.totalAmount.toLocaleString()}
                      </td>
                      <td className="py-3 text-center">
                        <span
                          className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                            o.status === 'Delivered'
                              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                              : o.status === 'Returned/Cancelled'
                              ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                              : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {o.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 2: Profit & Loss (Super-Admin Only) */}
        {activeReportTab === 'profit_loss' && canViewFinancials && (
          <div className="space-y-6 max-w-4xl mx-auto">
            <div className="border border-slate-200 dark:border-slate-800 rounded-2xl p-6 bg-slate-50/50 dark:bg-slate-800/30">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  Profit &amp; Loss Statement — {activeFilterLabel}
                </h3>
                <span className="text-xs font-mono text-slate-500">
                  Allocation Basis: {allocationSettings.defaultRule.basis.toUpperCase()}
                </span>
              </div>

              {scopedPnlRow ? (
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Sales Revenue</span>
                    <span className="font-bold font-mono tabular-nums">
                      ৳ {scopedPnlRow.salesRevenue.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Other &amp; Manual Income</span>
                    <span className="font-bold font-mono tabular-nums">
                      ৳ {(scopedPnlRow.manualIncome + scopedPnlRow.preOrderOtherIncome).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Cost of Goods Sold (COGS)</span>
                    <span className="font-bold font-mono text-rose-600 tabular-nums">
                      - ৳ {scopedPnlRow.cogs.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 rounded-xl">
                    <span className="font-bold">Gross Profit</span>
                    <span className="font-black font-mono tabular-nums">
                      ৳ {scopedPnlRow.grossProfit.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Direct Expenses &amp; Losses</span>
                    <span className="font-bold font-mono text-rose-600 tabular-nums">
                      - ৳ {(scopedPnlRow.directExpenses + scopedPnlRow.directLosses).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 rounded-xl">
                    <span className="font-bold">Profit Before Shared Allocation</span>
                    <span className="font-black font-mono tabular-nums">
                      ৳ {scopedPnlRow.profitBeforeAllocation.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-amber-700 dark:text-amber-400">Allocated Shared Overhead</span>
                    <span className="font-bold font-mono text-amber-700 dark:text-amber-400 tabular-nums">
                      - ৳ {scopedPnlRow.allocatedSharedTotal.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-3 bg-gold-500/10 border border-gold-500/20 px-4 rounded-xl text-base font-black">
                    <span>Net Profit After Shared Allocation</span>
                    <span
                      className={`font-mono tabular-nums ${
                        scopedPnlRow.netProfitAfterAllocation >= 0 ? 'text-emerald-600' : 'text-rose-600'
                      }`}
                    >
                      ৳ {scopedPnlRow.netProfitAfterAllocation.toLocaleString()}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Gross Sales Revenue</span>
                    <span className="font-bold font-mono tabular-nums">
                      ৳ {brandReport.consolidated.salesRevenue.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Other &amp; Pre-Order Income</span>
                    <span className="font-bold font-mono tabular-nums">
                      ৳ {(brandReport.consolidated.manualIncome + brandReport.consolidated.preOrderOtherIncome).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Cost of Goods Sold (COGS)</span>
                    <span className="font-bold font-mono text-rose-600 tabular-nums">
                      - ৳ {brandReport.consolidated.cogs.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 rounded-xl">
                    <span className="font-bold">Consolidated Gross Profit</span>
                    <span className="font-black font-mono tabular-nums">
                      ৳ {brandReport.consolidated.grossProfit.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">
                      Operating Expenses (Direct: ৳{brandReport.consolidated.directExpenses.toLocaleString()} · Shared: ৳{brandReport.consolidated.sharedExpensesTotal.toLocaleString()} · Unassigned: ৳{brandReport.consolidated.unassignedExpensesTotal.toLocaleString()})
                    </span>
                    <span className="font-bold font-mono text-rose-600 tabular-nums">
                      - ৳ {brandReport.consolidated.totalExpenses.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-2 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400">Company Losses</span>
                    <span className="font-bold font-mono text-rose-600 tabular-nums">
                      - ৳ {brandReport.consolidated.totalLosses.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between py-3 bg-gold-500/10 border border-gold-500/20 px-4 rounded-xl text-base font-black">
                    <span>Consolidated Net Profit</span>
                    <span
                      className={`font-mono tabular-nums ${
                        brandReport.consolidated.netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
                      }`}
                    >
                      ৳ {brandReport.consolidated.netProfit.toLocaleString()}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 3: Product Ranks */}
        {activeReportTab === 'products_rank' && (
          <div className="space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Best-Selling Product Rankings ({activeFilterLabel})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                    <th className="pb-3 pl-2">Rank</th>
                    <th className="pb-3">Product Name</th>
                    <th className="pb-3 text-center">SKU</th>
                    <th className="pb-3 text-center">Units Sold</th>
                    <th className="pb-3 text-right">Revenue Generated</th>
                    <th className="pb-3 text-center">Available Stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {bestSellingProducts.map((p, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 pl-2 font-mono font-bold text-gold-600 dark:text-gold-400">
                        #{idx + 1}
                      </td>
                      <td className="py-3 font-semibold text-slate-900 dark:text-white">{p.name}</td>
                      <td className="py-3 text-center font-mono text-slate-500">{p.sku}</td>
                      <td className="py-3 text-center font-bold text-slate-900 dark:text-white tabular-nums">
                        {p.qty}
                      </td>
                      <td className="py-3 text-right font-black text-slate-900 dark:text-white tabular-nums">
                        ৳ {p.revenue.toLocaleString()}
                      </td>
                      <td className="py-3 text-center text-slate-600 dark:text-slate-400 tabular-nums">
                        {p.stock}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 4: Full Brand Comparison Matrix */}
        {activeReportTab === 'subbrand_comp' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Per-Brand Accounting &amp; Financial Comparison Matrix
                </h3>
                <p className="text-xs text-slate-500">
                  Side-by-side P&amp;L and inventory comparison across selling brands with Shared Cost Allocation applied cleanly at report level.
                </p>
              </div>
              <span className="text-xs font-mono font-bold px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200">
                Recon Diff: ৳{brandReport.consolidated.reconciliationDiff.toFixed(2)}
              </span>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th className="py-2.5 px-3">Brand</th>
                    <th className="py-2.5 px-2 text-right">Orders</th>
                    <th className="py-2.5 px-2 text-right">Sales Rev</th>
                    <th className="py-2.5 px-2 text-right">Other Inc</th>
                    {canViewFinancials && (
                      <>
                        <th className="py-2.5 px-2 text-right">COGS</th>
                        <th className="py-2.5 px-2 text-right">Gross Profit</th>
                        <th className="py-2.5 px-2 text-right">Direct Exp+Loss</th>
                        <th className="py-2.5 px-2 text-right">Before Shared</th>
                        <th className="py-2.5 px-2 text-right">Alloc Shared</th>
                        <th className="py-2.5 px-2 text-right">Net After Alloc</th>
                      </>
                    )}
                    <th className="py-2.5 px-2 text-right">Due Recv</th>
                    <th className="py-2.5 px-2 text-right">Stock Val</th>
                    <th className="py-2.5 px-3 text-right">In-Transit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {[...brandReport.brandRows, brandReport.sharedRow, brandReport.unassignedRow]
                    .filter(
                      (r) =>
                        r.kind === 'selling' ||
                        r.totalRevenue !== 0 ||
                        r.directExpenses !== 0 ||
                        r.directLosses !== 0 ||
                        r.warehouseInventoryValue !== 0 ||
                        r.customerDueReceivables !== 0
                    )
                    .map((row) => (
                      <tr key={row.code} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white">
                          {row.label} <span className="text-[11px] text-slate-400">({row.code})</span>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">{row.ordersCount}</td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                          ৳{row.salesRevenue.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                          ৳{(row.manualIncome + row.preOrderOtherIncome).toLocaleString()}
                        </td>
                        {canViewFinancials && (
                          <>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                              ৳{row.cogs.toLocaleString()}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold">
                              ৳{row.grossProfit.toLocaleString()}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-rose-600">
                              ৳{(row.directExpenses + row.directLosses).toLocaleString()}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums font-bold">
                              ৳{row.profitBeforeAllocation.toLocaleString()}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-amber-700">
                              ৳{row.allocatedSharedTotal.toLocaleString()}
                            </td>
                            <td
                              className={`py-2.5 px-2 text-right font-mono tabular-nums font-black ${
                                row.netProfitAfterAllocation >= 0 ? 'text-emerald-600' : 'text-rose-600'
                              }`}
                            >
                              ৳{row.netProfitAfterAllocation.toLocaleString()}
                            </td>
                          </>
                        )}
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                          ৳{row.customerDueReceivables.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                          ৳{row.warehouseInventoryValue.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          ৳{row.inventoryInTransit.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-900 dark:border-slate-600 bg-slate-100/70 dark:bg-slate-800 font-black">
                    <td className="py-3 px-3">CONSOLIDATED</td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      {brandReport.consolidated.ordersCount}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.salesRevenue.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{(brandReport.consolidated.manualIncome + brandReport.consolidated.preOrderOtherIncome).toLocaleString()}
                    </td>
                    {canViewFinancials && (
                      <>
                        <td className="py-3 px-2 text-right font-mono tabular-nums">
                          ৳{brandReport.consolidated.cogs.toLocaleString()}
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums">
                          ৳{brandReport.consolidated.grossProfit.toLocaleString()}
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums text-rose-600">
                          ৳{(brandReport.consolidated.totalExpenses + brandReport.consolidated.totalLosses).toLocaleString()}
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums">
                          ৳{brandReport.consolidated.netProfitBeforeAllocation.toLocaleString()}
                        </td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums text-slate-500">৳0</td>
                        <td className="py-3 px-2 text-right font-mono tabular-nums text-emerald-600">
                          ৳{brandReport.consolidated.netProfit.toLocaleString()}
                        </td>
                      </>
                    )}
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.customerDueReceivables.toLocaleString()}
                    </td>
                    <td className="py-3 px-2 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.warehouseInventoryValue.toLocaleString()}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      ৳{brandReport.consolidated.inventoryInTransit.toLocaleString()}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Top Products per Brand Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {brandReport.brandRows.map((row) => {
                const topList = topProductsByBrand.get(row.code) || [];
                return (
                  <div
                    key={row.code}
                    className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-2">
                      <span className="font-bold text-slate-900 dark:text-white">
                        {row.label} ({row.code}) — Top Products
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {row.warehouseStockUnits} units in stock
                      </span>
                    </div>
                    {topList.length === 0 ? (
                      <div className="text-slate-400 italic py-2">No sales in selected period.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {topList.map((tp, i) => (
                          <div key={i} className="flex items-center justify-between">
                            <span className="truncate pr-2 text-slate-700 dark:text-slate-300">
                              {i + 1}. {tp.name} ({tp.qty}x)
                            </span>
                            <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums shrink-0">
                              ৳{tp.revenue.toLocaleString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Tab 5: Sales Channels */}
        {activeReportTab === 'channels' && (
          <div className="space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Sales Channels Distribution ({activeFilterLabel})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                    <th className="pb-3 pl-2">Channel Name</th>
                    <th className="pb-3 text-center">Total Orders</th>
                    <th className="pb-3 text-right">Revenue Generated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {channelBreakdown.map((ch, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 pl-2 font-bold text-slate-900 dark:text-white">{ch.name}</td>
                      <td className="py-3 text-center font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                        {ch.count}
                      </td>
                      <td className="py-3 text-right font-black text-slate-900 dark:text-white tabular-nums">
                        ৳ {ch.revenue.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
