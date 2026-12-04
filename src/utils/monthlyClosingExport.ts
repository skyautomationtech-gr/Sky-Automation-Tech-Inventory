import type { MonthlyClosingReportData } from '../types';
import { formatDhakaDateTime } from './dhakaDate';
import { sanitizeClonedDomForHtml2Canvas } from './html2canvasColorSanitize';

export interface MonthlyExportMeta {
  version: number;
  reason?: string;
  generatedByName?: string;
  generatedAt?: number;
}

const FONT_STACK = "'Inter', 'Hind Siliguri', Arial, Helvetica, sans-serif";

function esc(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBdt(n: unknown): string {
  const num = Number(n);
  const clean = Number.isFinite(num) ? num : 0;
  const abs = Math.abs(clean);
  const str = abs.toLocaleString('en-BD', {
    minimumFractionDigits: abs % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return clean < 0 ? `-৳${str}` : `৳${str}`;
}

function fmtPct(n: unknown): string {
  const num = Number(n);
  return `${(Number.isFinite(num) ? num : 0).toFixed(1)}%`;
}

function fmtInt(n: unknown): string {
  const num = Number(n);
  return Math.round(Number.isFinite(num) ? num : 0).toLocaleString('en-US');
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

interface TableColumnSpec {
  header: string;
  align?: 'left' | 'right' | 'center';
  width?: string;
}

function renderSimpleTable(
  columns: TableColumnSpec[],
  rows: Array<Array<string>>,
  emptyMsg = 'No records in this period.'
): string {
  const ths = columns
    .map(
      (c) =>
        `<th style="padding:5px 6px;border-top:1.5px solid #000000;border-bottom:1.5px solid #000000;background:#f2f2f2;color:#000000;font-size:9px;font-weight:700;text-align:${
          c.align || 'left'
        };${c.width ? `width:${c.width};` : ''}">${esc(c.header)}</th>`
    )
    .join('');

  const tbody =
    rows.length === 0
      ? `<tr><td colspan="${columns.length}" style="padding:10px 6px;border-bottom:1px solid #d4d4d4;text-align:center;font-size:9px;color:#555555;">${esc(
          emptyMsg
        )}</td></tr>`
      : rows
          .map((r, idx) => {
            const bg = idx % 2 === 1 ? '#fafafa' : '#ffffff';
            return `<tr style="background:${bg};break-inside:avoid;">${r
              .map(
                (cell, ci) =>
                  `<td style="padding:4.5px 6px;border-bottom:1px solid #d4d4d4;color:#111111;font-size:9px;line-height:1.35;text-align:${
                    columns[ci]?.align || 'left'
                  };font-variant-numeric:tabular-nums;">${esc(cell)}</td>`
              )
              .join('')}</tr>`;
          })
          .join('');

  return `<table style="width:100%;border-collapse:collapse;table-layout:auto;margin-bottom:10px;">
    <thead><tr>${ths}</tr></thead>
    <tbody>${tbody}</tbody>
  </table>`;
}

function renderSectionHeading(num: string, title: string, subtitle?: string): string {
  return `<div style="border-bottom:1.5px solid #000000;padding-bottom:3px;margin:10px 0 6px 0;">
    <div style="font-size:11px;font-weight:800;color:#000000;letter-spacing:0.02em;text-transform:uppercase;">${esc(
      num
    )} &mdash; ${esc(title)}</div>
    ${
      subtitle
        ? `<div style="font-size:8.5px;color:#444444;margin-top:1px;">${esc(subtitle)}</div>`
        : ''
    }
  </div>`;
}

function renderStatGrid(
  items: Array<{ label: string; value: string; note?: string }>,
  cols = 4
): string {
  return `<div style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:6px;margin-bottom:8px;">
    ${items
      .map(
        (it) => `<div style="border:1px solid #333333;padding:6px 8px;background:#ffffff;">
          <div style="font-size:8px;color:#444444;text-transform:uppercase;font-weight:700;letter-spacing:0.03em;">${esc(
            it.label
          )}</div>
          <div style="font-size:12px;color:#000000;font-weight:800;margin-top:2px;font-variant-numeric:tabular-nums;">${esc(
            it.value
          )}</div>
          ${
            it.note
              ? `<div style="font-size:7.5px;color:#555555;margin-top:1px;">${esc(it.note)}</div>`
              : ''
          }
        </div>`
      )
      .join('')}
  </div>`;
}

function chunkRows<T>(rows: T[], chunkSize: number): T[][] {
  if (!rows || rows.length === 0) return [[]];
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    out.push(rows.slice(i, i + chunkSize));
  }
  return out;
}

/**
 * Builds ordered, row-safe A4 portrait pages (each page has explicit black & white hex styling only,
 * consistent page header, DRAFT watermark when applicable, and Page X of Y footer).
 */
export function buildMonthlyClosingPrintPagesHtml(
  report: MonthlyClosingReportData,
  meta: MonthlyExportMeta = { version: 1 }
): string[] {
  const pm = report.periodMetrics;
  const generatedStr = formatDhakaDateTime(meta.generatedAt || report.generatedAt || Date.now());
  const statusLabel = report.isDraft ? 'DRAFT (MONTH TO DATE)' : `FINAL v${meta.version}`;

  const rawPageBodies: Array<{ sectionTag: string; html: string }> = [];

  // PAGE 1: COVER / EXECUTIVE SUMMARY
  const coverKpis = [
    { label: 'Sales Revenue', value: fmtBdt(pm.salesRevenue), note: `${pm.ordersCount} valid order(s)` },
    { label: 'COGS', value: fmtBdt(pm.cogs), note: 'Product landed/cost basis' },
    { label: 'Gross Profit', value: fmtBdt(pm.grossProfit), note: `Margin: ${fmtPct(pm.grossMarginPct)}` },
    { label: 'Other Income', value: fmtBdt(pm.manualIncome + pm.preOrderOtherIncome), note: 'Manual + Pre-Order fees' },
    { label: 'Operating Expenses', value: fmtBdt(pm.expensesTotal), note: `${report.section4Expenses.byCategory.length} categories` },
    { label: 'Losses', value: fmtBdt(pm.lossesTotal), note: `${report.section5Losses.lossMakingOrdersCount} loss order(s) memo` },
    { label: 'Net Operating Profit', value: fmtBdt(pm.netProfit), note: `Net Margin: ${fmtPct(pm.netMarginPct)}` },
    { label: 'Stock-In Purchases', value: fmtBdt(pm.stockInPurchasesTotal), note: `${fmtInt(pm.stockInUnits)} units stocked in` },
    { label: 'Closing Cash (Hand)', value: fmtBdt(report.section10CashBalances.actualClosingCash), note: `Opening: ${fmtBdt(report.section10CashBalances.openingCash)}` },
    { label: 'Own Cash (Excl. Adv.)', value: fmtBdt(report.section10CashBalances.ownCash), note: `Advances: ${fmtBdt(report.section10CashBalances.customerAdvancesHeld)}` },
    { label: 'Warehouse Inventory', value: fmtBdt(report.section7Inventory.totalCostValue), note: `${fmtInt(report.section7Inventory.totalQty)} units` },
    { label: 'Customer Due / Sup. Pay', value: fmtBdt(report.section9ReceivablesPayables.customerDueTotal), note: `Suppliers: ${fmtBdt(report.section9ReceivablesPayables.supplierBalancesTotal)}` },
  ];

  const coverHtml = `
    <div style="border:2px solid #000000;padding:12px 14px;margin-bottom:10px;background:#ffffff;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
        <div>
          <div style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#444444;">${esc(
            report.companyName
          )} &mdash; ${esc(report.parentCreditLine)}</div>
          <div style="font-size:19px;font-weight:800;color:#000000;margin-top:2px;">MONTHLY CLOSING REPORT</div>
          <div style="font-size:12px;font-weight:700;color:#111111;margin-top:2px;">${esc(
            report.monthTitle
          )} (${esc(report.dateRangeLabel)} Asia/Dhaka)</div>
        </div>
        <div style="text-align:right;">
          <div style="border:1.5px solid #000000;padding:3px 8px;font-size:9px;font-weight:800;color:#000000;display:inline-block;">${esc(
            statusLabel
          )}</div>
          <div style="font-size:8.5px;color:#333333;margin-top:4px;">Scope: <strong>${esc(
            report.brandScopeLabel
          )}</strong></div>
          <div style="font-size:8.5px;color:#333333;">Prepared by: <strong>${esc(
            meta.generatedByName || 'Super Admin'
          )}</strong></div>
        </div>
      </div>
    </div>

    ${renderSectionHeading('Executive Summary', 'Key Financial Figures', 'Uses canonical Part 3A Finance Summary & Part 2 Accounting formulas')}
    ${renderStatGrid(coverKpis, 4)}

    ${renderSectionHeading('At A Glance', 'Closing P&L & Cash Identity Equation')}
    ${renderSimpleTable(
      [
        { header: 'Statement Line', align: 'left' },
        { header: 'Amount (BDT)', align: 'right', width: '130px' },
        { header: 'Notes', align: 'left' },
      ],
      [
        ['1. Sales Revenue (Net of Discounts)', fmtBdt(pm.salesRevenue), `${pm.ordersCount} non-cancelled orders`],
        ['2. Less: Cost of Goods Sold (COGS)', fmtBdt(-pm.cogs), 'Product & pre-order landed cost'],
        ['3. Gross Profit', fmtBdt(pm.grossProfit), `Gross Margin ${fmtPct(pm.grossMarginPct)}`],
        ['4. Plus: Other Income (Manual + Pre-Order Fees)', fmtBdt(pm.manualIncome + pm.preOrderOtherIncome), 'Excluding order_sale double counts'],
        ['5. Less: Operating Expenses', fmtBdt(-pm.expensesTotal), pm.allocatedSharedExpenses > 0 ? `Plus allocated shared: ${fmtBdt(pm.allocatedSharedExpenses)}` : 'Direct & shared expenses'],
        ['6. Less: Company Losses', fmtBdt(-pm.lossesTotal), 'Damage, courier lost, write-offs'],
        ['7. Net Operating Profit', fmtBdt(pm.netProfit), `Net Margin ${fmtPct(pm.netMarginPct)}`],
        ['Cash Equation: Opening + In - Out', fmtBdt(report.section10CashBalances.expectedClosingCash), `Actual Cash: ${fmtBdt(report.section10CashBalances.actualClosingCash)} (${report.section10CashBalances.cashIdentityOk ? 'MATCHED' : 'CHECK DIFF'})`],
      ]
    )}

    <div style="border:1px solid #999999;padding:8px 10px;background:#f8f8f8;font-size:8.5px;color:#222222;line-height:1.45;">
      <strong>Report Contents (Sections 1&ndash;12):</strong> Sales Analysis &bull; Purchases (Stock-In &amp; Fixed Assets) &bull; COGS &amp; Gross Profit &bull; Operating Expenses &bull; Losses &amp; Loss Orders &bull; Multi-Brand P&amp;L &bull; Inventory Valuation &bull; Pre-Order &amp; Sourcing &bull; Receivables &amp; Payables Aging &bull; Cash &amp; Balances &bull; Brand Comparison &bull; Automated Verification &amp; Sign-Off.
    </div>
  `;
  rawPageBodies.push({ sectionTag: 'Cover & Summary', html: coverHtml });

  // SECTION 1: SALES (1A: Summary, Channel, Payment Method, Cancellations + Daily Sales chunks)
  const dailyChunks = chunkRows(report.section1Sales.dailySales, 22);
  dailyChunks.forEach((slice, idx) => {
    const headerPart =
      idx === 0
        ? `
      ${renderSectionHeading('Section 1', 'Sales Breakdown & Daily Trend', `Total Income: ${fmtBdt(pm.totalIncome)} | Discounts: ${fmtBdt(pm.discountTotal)} | Delivery Charged: ${fmtBdt(pm.deliveryChargeTotal)}`)}
      ${renderStatGrid(
        [
          { label: 'Orders Count', value: fmtInt(report.section1Sales.ordersCount) },
          { label: 'Collected on Creation', value: fmtBdt(report.section1Sales.salesCollected) },
          { label: 'Due Created', value: fmtBdt(report.section1Sales.dueCreated) },
          { label: 'Cancelled / Returned', value: `${report.section1Sales.cancelledOrdersCount} (${fmtBdt(report.section1Sales.cancelledOrdersValue)})` },
        ],
        4
      )}
    `
        : renderSectionHeading('Section 1 (Cont.)', `Daily Sales Trend (${idx + 1}/${dailyChunks.length})`);

    rawPageBodies.push({
      sectionTag: 'Section 1 — Sales',
      html: `
        ${headerPart}
        ${renderSimpleTable(
          [
            { header: 'Date (Asia/Dhaka)', align: 'left' },
            { header: 'Orders', align: 'right' },
            { header: 'Sales Revenue', align: 'right' },
            { header: 'COGS', align: 'right' },
            { header: 'Gross Profit', align: 'right' },
          ],
          slice.map((d) => [
            d.date,
            fmtInt(d.ordersCount),
            fmtBdt(d.salesRevenue),
            fmtBdt(d.cogs),
            fmtBdt(d.grossProfit),
          ])
        )}
      `,
    });
  });

  // SECTION 1B: Channel, Payment Method, Top 10 Products & Best Customers
  rawPageBodies.push({
    sectionTag: 'Section 1 — Channels & Leaders',
    html: `
      ${renderSectionHeading('Section 1 (Cont.)', 'Sales by Channel & Payment Method')}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <div>
          <div style="font-size:9px;font-weight:700;margin-bottom:3px;">By Sales Channel</div>
          ${renderSimpleTable(
            [
              { header: 'Channel', align: 'left' },
              { header: 'Orders', align: 'right' },
              { header: 'Revenue', align: 'right' },
              { header: 'Share', align: 'right' },
            ],
            report.section1Sales.byChannel.map((c) => [c.label, fmtInt(c.count), fmtBdt(c.amount), fmtPct(c.pct)])
          )}
        </div>
        <div>
          <div style="font-size:9px;font-weight:700;margin-bottom:3px;">By Payment Method</div>
          ${renderSimpleTable(
            [
              { header: 'Method', align: 'left' },
              { header: 'Orders', align: 'right' },
              { header: 'Revenue', align: 'right' },
              { header: 'Share', align: 'right' },
            ],
            report.section1Sales.byPaymentMethod.map((p) => [p.label, fmtInt(p.count), fmtBdt(p.amount), fmtPct(p.pct)])
          )}
        </div>
      </div>

      ${renderSectionHeading('Section 1 (Cont.)', 'Top 10 Products by Revenue')}
      ${renderSimpleTable(
        [
          { header: 'Product', align: 'left' },
          { header: 'Brand', align: 'left' },
          { header: 'Qty', align: 'right' },
          { header: 'Revenue', align: 'right' },
          { header: 'Gross Profit', align: 'right' },
        ],
        report.section1Sales.topProductsByRevenue.map((p) => [
          p.productName,
          p.subBrand || '—',
          fmtInt(p.qty),
          fmtBdt(p.revenue),
          fmtBdt(p.grossProfit),
        ])
      )}
    `,
  });

  rawPageBodies.push({
    sectionTag: 'Section 1 — Top Qty & Customers',
    html: `
      ${renderSectionHeading('Section 1 (Cont.)', 'Top 10 Products by Quantity Sold')}
      ${renderSimpleTable(
        [
          { header: 'Product', align: 'left' },
          { header: 'Category', align: 'left' },
          { header: 'Qty Sold', align: 'right' },
          { header: 'Revenue', align: 'right' },
        ],
        report.section1Sales.topProductsByQty.map((p) => [
          p.productName,
          p.category,
          fmtInt(p.qty),
          fmtBdt(p.revenue),
        ])
      )}

      ${renderSectionHeading('Section 1 (Cont.)', 'Top 10 Best Customers')}
      ${renderSimpleTable(
        [
          { header: 'Customer Name', align: 'left' },
          { header: 'Phone', align: 'left' },
          { header: 'Orders', align: 'right' },
          { header: 'Total Billed', align: 'right' },
          { header: 'Paid', align: 'right' },
          { header: 'Due', align: 'right' },
        ],
        report.section1Sales.bestCustomers.map((c) => [
          c.customerName,
          c.customerPhone || '—',
          fmtInt(c.ordersCount),
          fmtBdt(c.totalSpent),
          fmtBdt(c.amountPaid),
          fmtBdt(c.amountDue),
        ])
      )}
    `,
  });

  // SECTION 2: PURCHASES & SECTION 3: COGS & GROSS PROFIT
  rawPageBodies.push({
    sectionTag: 'Sections 2 & 3 — Purchases & COGS',
    html: `
      ${renderSectionHeading('Section 2', 'Purchases (Inventory Stock-In vs Fixed Assets Separate)', 'Stock-In purchases and Company Asset purchases are tracked separately without double-counting')}
      ${renderStatGrid(
        [
          { label: 'Stock-In Total', value: fmtBdt(report.section2Purchases.stockInPurchasesTotal), note: `${fmtInt(report.section2Purchases.stockInUnits)} units` },
          { label: 'Asset Purchases (CapEx)', value: fmtBdt(report.section2Purchases.fixedAssetPurchasesTotal), note: `${report.section2Purchases.fixedAssetPurchases.length} entries` },
        ],
        2
      )}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <div>
          <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Stock-In by Supplier</div>
          ${renderSimpleTable(
            [
              { header: 'Supplier', align: 'left' },
              { header: 'Units', align: 'right' },
              { header: 'Amount', align: 'right' },
            ],
            report.section2Purchases.stockInBySupplier.slice(0, 10).map((s) => [s.label, fmtInt(s.count), fmtBdt(s.amount)])
          )}
        </div>
        <div>
          <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Stock-In by Category</div>
          ${renderSimpleTable(
            [
              { header: 'Category', align: 'left' },
              { header: 'Units', align: 'right' },
              { header: 'Amount', align: 'right' },
            ],
            report.section2Purchases.stockInByCategory.slice(0, 10).map((c) => [c.label, fmtInt(c.count), fmtBdt(c.amount)])
          )}
        </div>
      </div>

      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Fixed Asset / Company Purchases (Separate)</div>
      ${renderSimpleTable(
        [
          { header: 'Date', align: 'left' },
          { header: 'Title', align: 'left' },
          { header: 'Category', align: 'left' },
          { header: 'Paid Via', align: 'left' },
          { header: 'Amount', align: 'right' },
        ],
        report.section2Purchases.fixedAssetPurchases.slice(0, 8).map((p) => [
          p.date,
          p.title,
          p.category,
          p.paidVia,
          fmtBdt(p.amount),
        ])
      )}

      ${renderSectionHeading('Section 3', 'COGS & Gross Profit by Category')}
      ${renderSimpleTable(
        [
          { header: 'Category', align: 'left' },
          { header: 'Qty', align: 'right' },
          { header: 'Line Sales', align: 'right' },
          { header: 'COGS', align: 'right' },
          { header: 'Gross Profit', align: 'right' },
          { header: 'Margin', align: 'right' },
        ],
        report.section3Cogs.byCategory.slice(0, 12).map((c) => [
          c.category,
          fmtInt(c.qty),
          fmtBdt(c.revenue),
          fmtBdt(c.cogs),
          fmtBdt(c.grossProfit),
          fmtPct(c.marginPct),
        ])
      )}
    `,
  });

  // SECTION 4: EXPENSES
  rawPageBodies.push({
    sectionTag: 'Section 4 — Operating Expenses',
    html: `
      ${renderSectionHeading('Section 4', 'Operating Expenses Breakdown', `Direct/Scoped Total: ${fmtBdt(report.section4Expenses.expensesTotal)} | Allocated Shared Overhead: ${fmtBdt(report.section4Expenses.allocatedSharedExpenses)}`)}
      ${renderSimpleTable(
        [
          { header: 'Expense Category', align: 'left' },
          { header: 'Entries', align: 'right' },
          { header: 'Amount', align: 'right' },
          { header: '% of Total', align: 'right' },
        ],
        report.section4Expenses.byCategory.slice(0, 14).map((e) => [
          e.category,
          fmtInt(e.count),
          fmtBdt(e.amount),
          fmtPct(e.pct),
        ])
      )}

      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Top Expense Entries</div>
      ${renderSimpleTable(
        [
          { header: 'Date', align: 'left' },
          { header: 'Category', align: 'left' },
          { header: 'Method', align: 'left' },
          { header: 'Brand', align: 'left' },
          { header: 'Notes', align: 'left' },
          { header: 'Amount', align: 'right' },
        ],
        report.section4Expenses.topExpenses.slice(0, 12).map((e) => [
          e.date,
          e.category,
          e.paymentMethod,
          e.subBrand,
          e.notes || e.supplierName || '—',
          fmtBdt(e.amount),
        ])
      )}
    `,
  });

  // SECTION 5: LOSSES & LOSS-MAKING ORDERS
  rawPageBodies.push({
    sectionTag: 'Section 5 — Losses & Write-Offs',
    html: `
      ${renderSectionHeading('Section 5', 'Company Losses, Damaged Stock & Loss-Making Orders')}
      ${renderStatGrid(
        [
          { label: 'Total Losses', value: fmtBdt(report.section5Losses.lossesTotal) },
          { label: 'Damaged Stock', value: `${fmtInt(report.section5Losses.damagedStockCount)} (${fmtBdt(report.section5Losses.damagedStockAmount)})` },
          { label: 'Write-Offs / Theft', value: fmtBdt(report.section5Losses.writeOffsAmount) },
          { label: 'Loss-Making Orders (Memo)', value: `${report.section5Losses.lossMakingOrdersCount} (${fmtBdt(report.section5Losses.lossMakingOrdersLossAmount)})` },
        ],
        4
      )}
      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Company Losses &amp; Damaged Stock Entries</div>
      ${renderSimpleTable(
        [
          { header: 'Date', align: 'left' },
          { header: 'Title', align: 'left' },
          { header: 'Type', align: 'left' },
          { header: 'Brand', align: 'left' },
          { header: 'Amount', align: 'right' },
        ],
        report.section5Losses.companyLossesList.slice(0, 12).map((l) => [
          l.date,
          l.title,
          l.reason,
          l.subBrand,
          fmtBdt(l.amount),
        ])
      )}
      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Loss-Making Orders (Selling Price &lt; COGS)</div>
      ${renderSimpleTable(
        [
          { header: 'Date', align: 'left' },
          { header: 'Order ID', align: 'left' },
          { header: 'Customer', align: 'left' },
          { header: 'Brand', align: 'left' },
          { header: 'Revenue', align: 'right' },
          { header: 'COGS', align: 'right' },
          { header: 'Loss', align: 'right' },
        ],
        report.section5Losses.lossMakingOrdersList.slice(0, 10).map((lo) => [
          lo.date,
          lo.orderId,
          lo.customerName,
          lo.subBrand,
          fmtBdt(lo.revenue),
          fmtBdt(lo.cogs),
          fmtBdt(lo.lossAmount),
        ])
      )}
    `,
  });

  // SECTION 6: P&L STATEMENT & SECTION 11: BRAND COMPARISON
  const bc = report.brandComparison;
  const pnlBrandCols = bc.rows.slice(0, 4);
  rawPageBodies.push({
    sectionTag: 'Sections 6 & 11 — P&L & Brand Comparison',
    html: `
      ${renderSectionHeading('Section 6', 'Profit & Loss (P&L) Statement — Consolidated & Per Brand', 'Part 2 Shared Overhead Allocation preserves exact Consolidated Net Operating Profit (Diff = ৳0)')}
      ${renderSimpleTable(
        [
          { header: 'P&L Line Item', align: 'left' },
          ...pnlBrandCols.map((b) => ({ header: b.code, align: 'right' as const })),
          { header: 'Shared', align: 'right' },
          { header: 'Consolidated', align: 'right' },
        ],
        [
          ['Sales Revenue', ...pnlBrandCols.map((b) => fmtBdt(b.salesRevenue)), fmtBdt(bc.sharedRow.salesRevenue), fmtBdt(bc.consolidated.salesRevenue)],
          ['Other Income', ...pnlBrandCols.map((b) => fmtBdt(b.manualIncome + b.preOrderOtherIncome)), fmtBdt(bc.sharedRow.manualIncome + bc.sharedRow.preOrderOtherIncome), fmtBdt(bc.consolidated.manualIncome + bc.consolidated.preOrderOtherIncome)],
          ['Total Revenue', ...pnlBrandCols.map((b) => fmtBdt(b.totalRevenue)), fmtBdt(bc.sharedRow.totalRevenue), fmtBdt(bc.consolidated.totalRevenue)],
          ['Less: COGS', ...pnlBrandCols.map((b) => fmtBdt(-b.cogs)), fmtBdt(-bc.sharedRow.cogs), fmtBdt(-bc.consolidated.cogs)],
          ['Gross Profit', ...pnlBrandCols.map((b) => fmtBdt(b.grossProfit)), fmtBdt(bc.sharedRow.grossProfit), fmtBdt(bc.consolidated.grossProfit)],
          ['Direct Expenses', ...pnlBrandCols.map((b) => fmtBdt(-b.directExpenses)), fmtBdt(-bc.sharedRow.directExpenses), fmtBdt(-bc.consolidated.totalExpenses)],
          ['Direct Losses', ...pnlBrandCols.map((b) => fmtBdt(-b.directLosses)), fmtBdt(-bc.sharedRow.directLosses), fmtBdt(-bc.consolidated.totalLosses)],
          ['Allocated Shared Overhead', ...pnlBrandCols.map((b) => fmtBdt(-b.allocatedSharedTotal)), fmtBdt(bc.consolidated.allocatedSharedTotal), fmtBdt(0)],
          ['Net Profit After Allocation', ...pnlBrandCols.map((b) => fmtBdt(b.netProfitAfterAllocation)), fmtBdt(bc.sharedRow.netProfitAfterAllocation), fmtBdt(bc.consolidated.netProfit)],
        ]
      )}

      ${renderSectionHeading('Section 11', 'Brand Comparison & Asset Distribution')}
      ${renderSimpleTable(
        [
          { header: 'Brand', align: 'left' },
          { header: 'Orders', align: 'right' },
          { header: 'Pre-Orders', align: 'right' },
          { header: 'Sales', align: 'right' },
          { header: 'Net Profit', align: 'right' },
          { header: 'Inventory Value', align: 'right' },
          { header: 'Customer Due', align: 'right' },
        ],
        [
          ...bc.rows.map((r) => [
            `${r.label} (${r.code})`,
            fmtInt(r.ordersCount),
            fmtInt(r.preOrdersCount),
            fmtBdt(r.salesRevenue),
            fmtBdt(r.netProfitAfterAllocation),
            fmtBdt(r.warehouseInventoryValue),
            fmtBdt(r.customerDueReceivables),
          ]),
          [
            bc.sharedRow.label,
            fmtInt(bc.sharedRow.ordersCount),
            fmtInt(bc.sharedRow.preOrdersCount),
            fmtBdt(bc.sharedRow.salesRevenue),
            fmtBdt(bc.sharedRow.netProfitAfterAllocation),
            fmtBdt(bc.sharedRow.warehouseInventoryValue),
            fmtBdt(bc.sharedRow.customerDueReceivables),
          ],
          [
            'CONSOLIDATED TOTAL',
            fmtInt(bc.consolidated.ordersCount),
            fmtInt(bc.consolidated.preOrdersCount),
            fmtBdt(bc.consolidated.salesRevenue),
            fmtBdt(bc.consolidated.netProfit),
            fmtBdt(report.section7Inventory.totalCostValue),
            fmtBdt(report.section9ReceivablesPayables.customerDueOrderTotal),
          ],
        ]
      )}
    `,
  });

  // SECTION 7: INVENTORY AT MONTH END
  const inv = report.section7Inventory;
  rawPageBodies.push({
    sectionTag: 'Section 7 — Inventory Valuation',
    html: `
      ${renderSectionHeading('Section 7', 'Inventory at Month End', inv.valuationNote)}
      ${renderStatGrid(
        [
          { label: 'Total Stock Units', value: fmtInt(inv.totalQty), note: `Avail: ${fmtInt(inv.availableQty)} | Res: ${fmtInt(inv.reservedQty)}` },
          { label: 'Purchase Cost Value', value: fmtBdt(inv.totalCostValue) },
          { label: 'Secondary Selling Value', value: fmtBdt(inv.totalSellingValue), note: `Exp. Margin: ${fmtBdt(inv.expectedMarginAmount)} (${fmtPct(inv.expectedMarginPct)})` },
          { label: 'Stock Alerts', value: `OOS: ${inv.outOfStockCount} | Low: ${inv.lowStockCount}` },
        ],
        4
      )}
      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Inventory by Category</div>
      ${renderSimpleTable(
        [
          { header: 'Category', align: 'left' },
          { header: 'Qty', align: 'right' },
          { header: 'Reserved', align: 'right' },
          { header: 'Cost Value', align: 'right' },
          { header: 'Selling Value', align: 'right' },
        ],
        inv.byCategory.slice(0, 14).map((c) => [c.category, fmtInt(c.qty), fmtInt(c.reservedQty), fmtBdt(c.costValue), fmtBdt(c.sellingValue)])
      )}
      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Inventory by Brand</div>
      ${renderSimpleTable(
        [
          { header: 'Brand', align: 'left' },
          { header: 'Qty', align: 'right' },
          { header: 'Reserved', align: 'right' },
          { header: 'Cost Value', align: 'right' },
          { header: 'Selling Value', align: 'right' },
        ],
        inv.byBrand.map((b) => [b.label, fmtInt(b.qty), fmtInt(b.reservedQty), fmtBdt(b.costValue), fmtBdt(b.sellingValue)])
      )}
    `,
  });

  // SECTION 8: PRE-ORDER & CHINA SOURCING
  const po = report.section8PreOrders;
  rawPageBodies.push({
    sectionTag: 'Section 8 — Pre-Orders & Sourcing',
    html: `
      ${renderSectionHeading('Section 8', 'Pre-Order & China Sourcing Summary')}
      ${renderStatGrid(
        [
          { label: 'Supplier Paid (Month)', value: fmtBdt(po.supplierPaidInPeriod), note: `Open POs Paid: ${fmtBdt(po.supplierPaidForOpenOrders)}` },
          { label: 'Goods in Transit', value: fmtBdt(po.goodsInTransitValue), note: `${po.openPreOrdersCount} open POs (${po.qtyStillToArrive} qty)` },
          { label: 'Customer Advances Held', value: fmtBdt(po.customerAdvancesHeld), note: `Customer Due: ${fmtBdt(po.customerDueOnPreOrders)}` },
          { label: 'Month Activity', value: `Created: ${po.createdInMonthCount} | Rec: ${po.receivedInMonthCount}`, note: `Delivered: ${po.deliveredInMonthCount} | Cancelled: ${po.cancelledInMonthCount}` },
        ],
        4
      )}
      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Open Pre-Orders &amp; Expected Arrivals</div>
      ${renderSimpleTable(
        [
          { header: 'PO #', align: 'left' },
          { header: 'Customer', align: 'left' },
          { header: 'Brand', align: 'left' },
          { header: 'Status', align: 'left' },
          { header: 'ETA', align: 'left' },
          { header: 'Rem. Qty', align: 'right' },
          { header: 'Advance', align: 'right' },
          { header: 'Due', align: 'right' },
        ],
        po.nextExpectedArrivals.slice(0, 12).map((a) => [
          a.preOrderNumber,
          a.customerName,
          a.subBrand || '—',
          a.status,
          a.estimatedDeliveryDate || 'TBD',
          fmtInt(a.remainingQty),
          fmtBdt(a.advancePaid),
          fmtBdt(a.dueAmount),
        ])
      )}
    `,
  });

  // SECTION 9: RECEIVABLES & PAYABLES
  const rp = report.section9ReceivablesPayables;
  const cb = report.section10CashBalances;
  rawPageBodies.push({
    sectionTag: 'Section 9 — Receivables & Payables',
    html: `
      ${renderSectionHeading('Section 9', 'Receivables & Payables Aging')}
      ${renderStatGrid(
        [
          { label: 'Total Customer Due', value: fmtBdt(rp.customerDueTotal), note: `Orders: ${fmtBdt(rp.customerDueOrderTotal)} | PO: ${fmtBdt(rp.customerDuePreOrderTotal)}` },
          { label: 'Aging 0–30 / 31–60d', value: `${fmtBdt(rp.customerDueAging.bucket0_30)} / ${fmtBdt(rp.customerDueAging.bucket31_60)}` },
          { label: 'Aging 61–90 / 90+d', value: `${fmtBdt(rp.customerDueAging.bucket61_90)} / ${fmtBdt(rp.customerDueAging.bucket90Plus)}` },
          { label: 'Supplier Pay / Other Rec.', value: `${fmtBdt(rp.supplierBalancesTotal)} / ${fmtBdt(rp.otherReceivablesTotal)}` },
        ],
        4
      )}
      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Supplier Balances</div>
      ${renderSimpleTable(
        [
          { header: 'Supplier', align: 'left' },
          { header: 'Brand', align: 'left' },
          { header: 'Total Billed', align: 'right' },
          { header: 'Paid', align: 'right' },
          { header: 'Outstanding Due', align: 'right' },
        ],
        rp.supplierBalances.slice(0, 12).map((s) => [s.name, s.subBrand, fmtBdt(s.totalPurchases), fmtBdt(s.totalPaid), fmtBdt(s.outstandingDue)])
      )}
      <div style="font-size:9px;font-weight:700;margin-bottom:3px;">Other Receivables</div>
      ${renderSimpleTable(
        [
          { header: 'Borrower', align: 'left' },
          { header: 'Type', align: 'left' },
          { header: 'Paid Date', align: 'left' },
          { header: 'Status', align: 'left' },
          { header: 'Pending Amount', align: 'right' },
        ],
        rp.otherReceivablesList.slice(0, 10).map((r) => [r.borrowerName, r.type, r.paidDate || '—', r.status, fmtBdt(r.pendingAmount)])
      )}
    `,
  });

  // SECTION 10: CASH & BALANCES
  rawPageBodies.push({
    sectionTag: 'Section 10 — Cash & Balances',
    html: `
      ${renderSectionHeading('Section 10', 'Cash Flow & Account Balances', cb.cashModeNote)}
      ${renderStatGrid(
        [
          { label: 'Opening Cash', value: fmtBdt(cb.openingCash), note: cb.openingLabel },
          { label: 'Money In (Period)', value: fmtBdt(cb.moneyIn) },
          { label: 'Money Out (Period)', value: fmtBdt(cb.moneyOut) },
          { label: 'Closing Cash (Hand)', value: fmtBdt(cb.actualClosingCash), note: `Identity diff: ${fmtBdt(cb.closingDifference)}` },
        ],
        4
      )}
      ${renderSimpleTable(
        [
          { header: 'Account / Platform', align: 'left' },
          { header: 'Account No', align: 'left' },
          { header: 'Brand', align: 'left' },
          { header: 'Current Balance', align: 'right' },
          { header: 'Pending Settlement', align: 'right' },
        ],
        [
          ['Cash Drawer (Closing Cash on Hand)', 'Primary', report.brandScopeLabel, fmtBdt(cb.actualClosingCash), fmtBdt(0)],
          ...cb.accounts.map((a) => [a.platform, a.accountNo || '—', a.subBrand || 'Shared', fmtBdt(a.currentBalance), fmtBdt(a.pendingSettlement)]),
          ['Customer Advances Liability (Pre-Orders)', 'Liability', report.brandScopeLabel, fmtBdt(-cb.customerAdvancesHeld), fmtBdt(0)],
          ['Own Cash (Closing - Customer Advances)', 'Net Own Cash', report.brandScopeLabel, fmtBdt(cb.ownCash), fmtBdt(cb.paymentAccountsPendingTotal)],
          ['Owner Investment (Cumulative / Month)', `In Month: ${fmtBdt(cb.ownerInvestmentInMonth)}`, report.brandScopeLabel, fmtBdt(cb.ownerInvestmentTotal), fmtBdt(0)],
        ]
      )}
    `,
  });

  // SECTION 12: VERIFICATION & SIGN-OFF
  const v = report.verification;
  rawPageBodies.push({
    sectionTag: 'Section 12 — Verification & Sign-Off',
    html: `
      ${renderSectionHeading('Section 12', 'Audit Verification, Accounting Assumptions & Sign-Off', `Automated Check Status: ${v.allOk ? 'ALL CHECKS PASSED' : 'REVIEW REQUIRED'}`)}
      ${renderSimpleTable(
        [
          { header: 'Metric Checked', align: 'left' },
          { header: 'Monthly Closing', align: 'right' },
          { header: 'Raw Recompute', align: 'right' },
          { header: 'Reports / Overview Ref', align: 'right' },
          { header: 'Diff vs Raw', align: 'right' },
          { header: 'Status', align: 'center' },
        ],
        [
          ...v.rows.map((r) => [
            r.metric,
            fmtBdt(r.summaryValue),
            fmtBdt(r.rawValue),
            r.referenceValue !== undefined ? fmtBdt(r.referenceValue) : '—',
            fmtBdt(r.diffVsRaw),
            r.status,
          ]),
          [
            'Cash on Hand (Overview Match)',
            fmtBdt(v.overviewCashMatch.financeSummaryCash),
            fmtBdt(v.overviewCashMatch.overviewCash),
            fmtBdt(v.overviewCashMatch.overviewCash),
            fmtBdt(v.overviewCashMatch.diff),
            v.overviewCashMatch.status,
          ],
          [
            'Cash Identity (Open + In - Out = Close)',
            fmtBdt(report.section10CashBalances.expectedClosingCash),
            fmtBdt(report.section10CashBalances.actualClosingCash),
            fmtBdt(report.section10CashBalances.openingCash),
            fmtBdt(report.section10CashBalances.closingDifference),
            report.section10CashBalances.cashIdentityOk ? 'OK' : 'CHECK',
          ],
        ]
      )}

      <div style="border:1px solid #333333;padding:8px 10px;background:#fafafa;margin-bottom:14px;">
        <div style="font-size:9px;font-weight:800;color:#000000;text-transform:uppercase;margin-bottom:4px;">Accounting Methodology & Assumptions</div>
        <ul style="margin:0;padding-left:16px;font-size:8.5px;color:#222222;line-height:1.45;">
          ${report.assumptions.map((a) => `<li style="margin-bottom:2px;">${esc(a)}</li>`).join('')}
          ${
            meta.reason
              ? `<li><strong>Generation / Regeneration Reason:</strong> ${esc(meta.reason)}</li>`
              : ''
          }
        </ul>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:36px;margin-top:26px;padding-top:10px;">
        <div>
          <div style="border-top:1px solid #000000;padding-top:4px;font-size:9px;color:#000000;font-weight:700;">Prepared By: ${esc(
            meta.generatedByName || 'Super Admin'
          )}</div>
          <div style="font-size:8px;color:#555555;">Generated At: ${esc(generatedStr)} (Asia/Dhaka)</div>
        </div>
        <div>
          <div style="border-top:1px solid #000000;padding-top:4px;font-size:9px;color:#000000;font-weight:700;">Approved By (Director / Super Admin)</div>
          <div style="font-size:8px;color:#555555;">Date &amp; Official Seal</div>
        </div>
      </div>
    `,
  });

  const totalPages = rawPageBodies.length;
  return rawPageBodies.map((page, pageIdx) => {
    const pageNum = pageIdx + 1;
    const draftWatermark = report.isDraft
      ? `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:0;">
           <div style="transform:rotate(-32deg);font-size:88px;font-weight:900;color:#e5e5e5;letter-spacing:0.18em;user-select:none;">DRAFT</div>
         </div>`
      : '';

    return `<div style="position:relative;width:794px;min-height:1122px;padding:24px 28px 20px 28px;box-sizing:border-box;background:#ffffff;color:#000000;font-family:${FONT_STACK};display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;">
      ${draftWatermark}
      <div style="position:relative;z-index:1;">
        <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1.5px solid #000000;padding-bottom:6px;margin-bottom:10px;">
          <div>
            <div style="font-size:10px;font-weight:800;color:#000000;">${esc(
              report.companyName
            )} &mdash; Monthly Closing Report (${esc(report.monthTitle)})</div>
            <div style="font-size:8px;color:#444444;">Period: ${esc(
              report.dateRangeLabel
            )} (Asia/Dhaka) &bull; Brand: ${esc(report.brandScopeLabel)} &bull; ${esc(
      page.sectionTag
    )}</div>
          </div>
          <div style="text-align:right;font-size:8px;color:#111111;">
            <span style="border:1px solid #000000;padding:2px 6px;font-weight:800;">${esc(
              statusLabel
            )}</span>
          </div>
        </div>
        ${page.html}
      </div>

      <div style="position:relative;z-index:1;display:flex;justify-content:space-between;align-items:center;border-top:1px solid #999999;padding-top:6px;margin-top:8px;font-size:8px;color:#444444;">
        <span>${esc(report.companyName)} (${esc(report.parentCreditLine)}) &bull; Generated: ${esc(
      generatedStr
    )}</span>
        <span style="font-weight:700;color:#000000;">Page ${pageNum} of ${totalPages}</span>
      </div>
    </div>`;
  });
}

/**
 * Builds the strict 1-page Executive Summary PDF HTML string (pure B&W hex, no oklch).
 */
export function buildMonthlySummaryOnePageHtml(
  report: MonthlyClosingReportData,
  meta: MonthlyExportMeta = { version: 1 }
): string {
  const pm = report.periodMetrics;
  const generatedStr = formatDhakaDateTime(meta.generatedAt || report.generatedAt || Date.now());
  const statusLabel = report.isDraft ? 'DRAFT (MONTH TO DATE)' : `FINAL v${meta.version}`;
  const bc = report.brandComparison;
  const cb = report.section10CashBalances;
  const inv = report.section7Inventory;
  const rp = report.section9ReceivablesPayables;

  const draftWatermark = report.isDraft
    ? `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:0;">
         <div style="transform:rotate(-32deg);font-size:88px;font-weight:900;color:#e5e5e5;letter-spacing:0.18em;">DRAFT</div>
       </div>`
    : '';

  return `<div style="position:relative;width:794px;min-height:1122px;padding:24px 28px 20px 28px;box-sizing:border-box;background:#ffffff;color:#000000;font-family:${FONT_STACK};display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;">
    ${draftWatermark}
    <div style="position:relative;z-index:1;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #000000;padding-bottom:8px;margin-bottom:10px;">
        <div>
          <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#444444;">${esc(
            report.companyName
          )} &mdash; ${esc(report.parentCreditLine)}</div>
          <div style="font-size:17px;font-weight:800;color:#000000;margin-top:2px;">1-PAGE MONTHLY CLOSING SUMMARY</div>
          <div style="font-size:10.5px;font-weight:700;color:#222222;margin-top:1px;">${esc(
            report.monthTitle
          )} (${esc(report.dateRangeLabel)} Asia/Dhaka) &bull; ${esc(report.brandScopeLabel)}</div>
        </div>
        <div style="text-align:right;">
          <div style="border:1.5px solid #000000;padding:3px 8px;font-size:9px;font-weight:800;">${esc(
            statusLabel
          )}</div>
          <div style="font-size:8px;color:#444444;margin-top:3px;">Prepared: ${esc(generatedStr)}</div>
        </div>
      </div>

      ${renderStatGrid(
        [
          { label: 'Sales Revenue', value: fmtBdt(pm.salesRevenue), note: `${pm.ordersCount} orders` },
          { label: 'COGS', value: fmtBdt(pm.cogs), note: `Stock-In: ${fmtBdt(pm.stockInPurchasesTotal)}` },
          { label: 'Gross Profit', value: fmtBdt(pm.grossProfit), note: `Margin ${fmtPct(pm.grossMarginPct)}` },
          { label: 'Net Operating Profit', value: fmtBdt(pm.netProfit), note: `Net Margin ${fmtPct(pm.netMarginPct)}` },
          { label: 'Operating Expenses', value: fmtBdt(pm.expensesTotal), note: `Other Inc: ${fmtBdt(pm.manualIncome + pm.preOrderOtherIncome)}` },
          { label: 'Company Losses', value: fmtBdt(pm.lossesTotal), note: `${report.section5Losses.lossMakingOrdersCount} loss order(s)` },
          { label: 'Closing Cash', value: fmtBdt(cb.actualClosingCash), note: `Own Cash: ${fmtBdt(cb.ownCash)}` },
          { label: 'Inventory Value', value: fmtBdt(inv.totalCostValue), note: `${fmtInt(inv.totalQty)} units` },
          { label: 'Customer Due', value: fmtBdt(rp.customerDueTotal), note: `90+d: ${fmtBdt(rp.customerDueAging.bucket90Plus)}` },
          { label: 'Supplier Balances', value: fmtBdt(rp.supplierBalancesTotal), note: `Other Rec: ${fmtBdt(rp.otherReceivablesTotal)}` },
          { label: 'Pre-Orders Open', value: `${report.section8PreOrders.openPreOrdersCount} (${report.section8PreOrders.qtyStillToArrive} qty)`, note: `Advances: ${fmtBdt(report.section8PreOrders.customerAdvancesHeld)}` },
          { label: 'Owner Investment', value: fmtBdt(cb.ownerInvestmentTotal), note: `In Month: ${fmtBdt(cb.ownerInvestmentInMonth)}` },
        ],
        4
      )}

      ${renderSectionHeading('Brand Comparison', 'P&L & Balances by Selling Brand')}
      ${renderSimpleTable(
        [
          { header: 'Brand', align: 'left' },
          { header: 'Sales', align: 'right' },
          { header: 'COGS', align: 'right' },
          { header: 'Direct Exp/Loss', align: 'right' },
          { header: 'Shared Alloc.', align: 'right' },
          { header: 'Net Profit', align: 'right' },
        ],
        [
          ...bc.rows.map((r) => [
            `${r.label} (${r.code})`,
            fmtBdt(r.salesRevenue),
            fmtBdt(r.cogs),
            fmtBdt(r.directExpenses + r.directLosses),
            fmtBdt(r.allocatedSharedTotal),
            fmtBdt(r.netProfitAfterAllocation),
          ]),
          [
            'CONSOLIDATED TOTAL',
            fmtBdt(bc.consolidated.salesRevenue),
            fmtBdt(bc.consolidated.cogs),
            fmtBdt(bc.consolidated.totalExpenses + bc.consolidated.totalLosses),
            fmtBdt(0),
            fmtBdt(bc.consolidated.netProfit),
          ],
        ]
      )}

      ${renderSectionHeading('Cash Identity & Verification', 'Audit Reconciliation Summary')}
      ${renderSimpleTable(
        [
          { header: 'Control Check', align: 'left' },
          { header: 'Result / Formula', align: 'left' },
          { header: 'Status', align: 'center' },
        ],
        [
          [
            'Cash Equation',
            `Opening (${fmtBdt(cb.openingCash)}) + In (${fmtBdt(cb.moneyIn)}) - Out (${fmtBdt(cb.moneyOut)}) = ${fmtBdt(cb.expectedClosingCash)} | Actual: ${fmtBdt(cb.actualClosingCash)}`,
            cb.cashIdentityOk ? 'OK' : 'CHECK',
          ],
          [
            'Reports & Overview Cross-Check',
            `Profit Diff: ${fmtBdt(bc.consolidated.reconciliationDiff)} | Overview Cash Diff: ${fmtBdt(report.verification.overviewCashMatch.diff)}`,
            report.verification.allOk ? 'OK' : 'REVIEW',
          ],
          ['Inventory Valuation Basis', inv.valuationNote, inv.isExactMonthEnd ? 'MONTH-END' : 'GEN-TIME'],
        ]
      )}

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:36px;margin-top:20px;">
        <div>
          <div style="border-top:1px solid #000000;padding-top:4px;font-size:9px;font-weight:700;">Prepared By: ${esc(
            meta.generatedByName || 'Super Admin'
          )}</div>
        </div>
        <div>
          <div style="border-top:1px solid #000000;padding-top:4px;font-size:9px;font-weight:700;">Approved By (Director / Super Admin)</div>
        </div>
      </div>
    </div>

    <div style="position:relative;z-index:1;display:flex;justify-content:space-between;align-items:center;border-top:1px solid #999999;padding-top:6px;font-size:8px;color:#444444;">
      <span>${esc(report.companyName)} &bull; 1-Page Executive Summary</span>
      <span style="font-weight:700;color:#000000;">Page 1 of 1</span>
    </div>
  </div>`;
}

async function renderHtmlPagesToPdfBlob(
  pagesHtml: string[],
  onProgress?: (pct: number) => void
): Promise<Blob> {
  if (typeof document !== 'undefined' && (document as any).fonts?.ready) {
    try {
      await (document as any).fonts.ready;
    } catch {}
  }

  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
    import('html2canvas'),
    import('jspdf'),
  ]);

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
    compress: true,
  });

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-99999px';
  host.style.top = '0';
  host.style.zIndex = '-1';
  host.style.backgroundColor = '#ffffff';
  host.style.color = '#000000';
  document.body.appendChild(host);

  try {
    const total = Math.max(1, pagesHtml.length);
    for (let i = 0; i < total; i++) {
      host.innerHTML = pagesHtml[i];
      const pageEl = host.firstElementChild as HTMLElement | null;
      if (!pageEl) continue;

      const canvas = await html2canvas(pageEl, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
        onclone: (clonedDoc) => {
          sanitizeClonedDomForHtml2Canvas(clonedDoc);
        },
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.92);
      const pdfPageW = pdf.internal.pageSize.getWidth();
      const pdfPageH = pdf.internal.pageSize.getHeight();
      if (i > 0) pdf.addPage('a4', 'portrait');
      pdf.addImage(imgData, 'JPEG', 0, 0, pdfPageW, pdfPageH, undefined, 'FAST');
      onProgress?.(Math.round(((i + 1) / total) * 95));
      await new Promise((r) => setTimeout(r, 0));
    }

    onProgress?.(100);
    return pdf.output('blob');
  } finally {
    if (host.parentNode) host.parentNode.removeChild(host);
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function generateMonthlyClosingPdfBlob(
  report: MonthlyClosingReportData,
  meta: MonthlyExportMeta = { version: 1 },
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const pages = buildMonthlyClosingPrintPagesHtml(report, meta);
  return renderHtmlPagesToPdfBlob(pages, onProgress);
}

export async function downloadMonthlyClosingPdf(
  report: MonthlyClosingReportData,
  meta: MonthlyExportMeta = { version: 1 },
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const blob = await generateMonthlyClosingPdfBlob(report, meta, onProgress);
  const suffix = report.isDraft ? 'DRAFT' : `v${meta.version}`;
  const scope = report.brandScope === 'ALL' ? 'Consolidated' : report.brandScope;
  triggerBlobDownload(blob, `Monthly_Closing_${report.yearMonth}_${scope}_${suffix}.pdf`);
  return blob;
}

export async function downloadMonthlySummaryOnePagePdf(
  report: MonthlyClosingReportData,
  meta: MonthlyExportMeta = { version: 1 },
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const html = buildMonthlySummaryOnePageHtml(report, meta);
  const blob = await renderHtmlPagesToPdfBlob([html], onProgress);
  const suffix = report.isDraft ? 'DRAFT' : `v${meta.version}`;
  const scope = report.brandScope === 'ALL' ? 'Consolidated' : report.brandScope;
  triggerBlobDownload(blob, `Monthly_Summary_${report.yearMonth}_${scope}_${suffix}.pdf`);
  return blob;
}

/**
 * Pure workbook builder so automated verification tests can inspect every sheet & cell cleanly.
 */
export async function buildMonthlyClosingWorkbook(
  report: MonthlyClosingReportData,
  meta: MonthlyExportMeta = { version: 1 }
): Promise<{ workbook: any; sheetNames: string[] }> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const sheetNames: string[] = [];

  const appendAoaSheet = (name: string, rows: Array<Array<unknown>>) => {
    const safeName = name.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet';
    const sanitized = rows.map((row) =>
      row.map((cell) => {
        if (typeof cell === 'number') return sanitizeExcelCell(cell, true);
        return sanitizeExcelCell(cell, false);
      })
    );
    const ws = XLSX.utils.aoa_to_sheet(sanitized);
    XLSX.utils.book_append_sheet(wb, ws, safeName);
    sheetNames.push(safeName);
  };

  const pm = report.periodMetrics;

  // 0. Summary
  appendAoaSheet('Summary', [
    [`${report.companyName} — Monthly Closing Report`],
    [`Month: ${report.monthTitle}`, `Period: ${report.dateRangeLabel} (Asia/Dhaka)`, `Brand Scope: ${report.brandScopeLabel}`, `Status: ${report.isDraft ? 'DRAFT' : `FINAL v${meta.version}`}`],
    [],
    ['KPI Metric', 'Amount / Value'],
    ['Orders Count', pm.ordersCount],
    ['Sales Revenue', pm.salesRevenue],
    ['Discounts Total', pm.discountTotal],
    ['Delivery Charges (Memo)', pm.deliveryChargeTotal],
    ['COGS', pm.cogs],
    ['Gross Profit', pm.grossProfit],
    ['Gross Margin (%)', pm.grossMarginPct],
    ['Manual Income', pm.manualIncome],
    ['Pre-Order Other Income', pm.preOrderOtherIncome],
    ['Total Income', pm.totalIncome],
    ['Operating Expenses', pm.expensesTotal],
    ['Allocated Shared Expenses', pm.allocatedSharedExpenses],
    ['Company Losses', pm.lossesTotal],
    ['Allocated Shared Losses', pm.allocatedSharedLosses],
    ['Net Operating Profit', pm.netProfit],
    ['Net Margin (%)', pm.netMarginPct],
    ['Stock-In Purchases (Cost)', pm.stockInPurchasesTotal],
    ['Stock-In Units', pm.stockInUnits],
    ['Fixed Asset Purchases (Separate)', pm.fixedAssetPurchasesTotal],
    ['Closing Cash on Hand', report.section10CashBalances.actualClosingCash],
    ['Customer Advances Liability', report.section10CashBalances.customerAdvancesHeld],
    ['Own Cash (Closing - Advances)', report.section10CashBalances.ownCash],
    ['Warehouse Inventory Cost Value', report.section7Inventory.totalCostValue],
    ['Customer Due Total', report.section9ReceivablesPayables.customerDueTotal],
    ['Supplier Balances Total', report.section9ReceivablesPayables.supplierBalancesTotal],
  ]);

  // 1. Sales
  appendAoaSheet('1_Sales', [
    ['Daily Sales Trend'],
    ['Date', 'Orders', 'Sales Revenue', 'COGS', 'Gross Profit'],
    ...report.section1Sales.dailySales.map((d) => [d.date, d.ordersCount, d.salesRevenue, d.cogs, d.grossProfit]),
    [],
    ['By Channel'],
    ['Channel', 'Orders', 'Revenue', 'Share %'],
    ...report.section1Sales.byChannel.map((c) => [c.label, c.count, c.amount, c.pct || 0]),
    [],
    ['By Payment Method'],
    ['Payment Method', 'Orders', 'Revenue', 'Share %'],
    ...report.section1Sales.byPaymentMethod.map((p) => [p.label, p.count, p.amount, p.pct || 0]),
    [],
    ['Top 10 Products by Revenue'],
    ['Product', 'SKU', 'Brand', 'Category', 'Qty', 'Revenue', 'COGS', 'Gross Profit'],
    ...report.section1Sales.topProductsByRevenue.map((p) => [p.productName, p.sku || '', p.subBrand, p.category, p.qty, p.revenue, p.cogs, p.grossProfit]),
    [],
    ['Top 10 Products by Qty'],
    ['Product', 'Category', 'Qty', 'Revenue'],
    ...report.section1Sales.topProductsByQty.map((p) => [p.productName, p.category, p.qty, p.revenue]),
    [],
    ['Best Customers'],
    ['Customer Name', 'Phone', 'Orders', 'Total Billed', 'Paid', 'Due'],
    ...report.section1Sales.bestCustomers.map((c) => [c.customerName, c.customerPhone, c.ordersCount, c.totalSpent, c.amountPaid, c.amountDue]),
    [],
    ['Returns & Cancellations', 'Count', 'Cancelled Order Value'],
    ['Returned/Cancelled', report.section1Sales.cancelledOrdersCount, report.section1Sales.cancelledOrdersValue],
  ]);

  // 2. Purchases
  appendAoaSheet('2_Purchases', [
    ['Resale Inventory Stock-In Summary (from stockLogs type=in)'],
    ['Total Units', report.section2Purchases.stockInUnits, 'Total Cost', report.section2Purchases.stockInPurchasesTotal],
    [],
    ['By Supplier', 'Units', 'Amount', 'Share %'],
    ...report.section2Purchases.stockInBySupplier.map((s) => [s.label, s.count, s.amount, s.pct || 0]),
    [],
    ['By Category', 'Units', 'Amount', 'Share %'],
    ...report.section2Purchases.stockInByCategory.map((c) => [c.label, c.count, c.amount, c.pct || 0]),
    [],
    ['Fixed Asset / Company Purchases (Separate — NOT in Resale Stock-In)'],
    ['Date', 'Title', 'Category', 'Supplier', 'Paid Via', 'Brand', 'Amount'],
    ...report.section2Purchases.fixedAssetPurchases.map((p) => [p.date, p.title, p.category, p.supplier, p.paidVia, p.subBrand, p.amount]),
  ]);

  // 3. COGS & Gross Profit
  appendAoaSheet('3_COGS_GrossProfit', [
    ['Sales Revenue', report.section3Cogs.salesRevenue, 'COGS', report.section3Cogs.cogs, 'Gross Profit', report.section3Cogs.grossProfit, 'Margin %', report.section3Cogs.grossMarginPct],
    [],
    ['By Category', 'Qty', 'Line Revenue', 'COGS', 'Gross Profit', 'Margin %'],
    ...report.section3Cogs.byCategory.map((c) => [c.category, c.qty, c.revenue, c.cogs, c.grossProfit, c.marginPct]),
    [],
    ['By Brand', 'Orders', 'Sales Revenue', 'COGS', 'Gross Profit', 'Margin %'],
    ...report.section3Cogs.byBrand.map((b) => [b.label, b.ordersCount, b.salesRevenue, b.cogs, b.grossProfit, b.marginPct]),
  ]);

  // 4. Expenses
  appendAoaSheet('4_Expenses', [
    ['Expenses by Category', 'Count', 'Amount', '% of Total'],
    ...report.section4Expenses.byCategory.map((e) => [e.category, e.count, e.amount, e.pct]),
    [],
    ['Top Expenses'],
    ['Date', 'Category', 'Method', 'Supplier', 'Brand', 'Notes', 'Amount'],
    ...report.section4Expenses.topExpenses.map((e) => [e.date, e.category, e.paymentMethod, e.supplierName, e.subBrand, e.notes, e.amount]),
  ]);

  // 5. Losses
  appendAoaSheet('5_Losses', [
    ['Loss Summary'],
    ['Total Company Losses', report.section5Losses.lossesTotal],
    ['Damaged Stock Losses', report.section5Losses.damagedStockAmount, 'Count', report.section5Losses.damagedStockCount],
    ['Write-Offs / Theft / Depreciation', report.section5Losses.writeOffsAmount],
    ['Loss-Making Orders (Memo Count)', report.section5Losses.lossMakingOrdersCount, 'Memo Loss Amount', report.section5Losses.lossMakingOrdersLossAmount],
    [],
    ['Company Losses'],
    ['Date', 'Title', 'Reason', 'Brand', 'Amount'],
    ...report.section5Losses.companyLossesList.map((l) => [l.date, l.title, l.reason, l.subBrand, l.amount]),
    [],
    ['Loss-Making Orders'],
    ['Order ID', 'Date', 'Customer', 'Brand', 'Revenue', 'COGS', 'Loss'],
    ...report.section5Losses.lossMakingOrdersList.map((lo) => [lo.orderId, lo.date, lo.customerName, lo.subBrand, lo.revenue, lo.cogs, lo.lossAmount]),
  ]);

  // 6. P&L Statement
  const bc = report.brandComparison;
  appendAoaSheet('6_PnL_Statement', [
    ['Line Item', ...bc.rows.map((r) => r.code), 'Shared', 'Unassigned', 'Consolidated'],
    ['Sales Revenue', ...bc.rows.map((r) => r.salesRevenue), bc.sharedRow.salesRevenue, bc.unassignedRow.salesRevenue, bc.consolidated.salesRevenue],
    ['Manual Income', ...bc.rows.map((r) => r.manualIncome), bc.sharedRow.manualIncome, bc.unassignedRow.manualIncome, bc.consolidated.manualIncome],
    ['Pre-Order Other Income', ...bc.rows.map((r) => r.preOrderOtherIncome), bc.sharedRow.preOrderOtherIncome, bc.unassignedRow.preOrderOtherIncome, bc.consolidated.preOrderOtherIncome],
    ['Total Revenue', ...bc.rows.map((r) => r.totalRevenue), bc.sharedRow.totalRevenue, bc.unassignedRow.totalRevenue, bc.consolidated.totalRevenue],
    ['COGS', ...bc.rows.map((r) => r.cogs), bc.sharedRow.cogs, bc.unassignedRow.cogs, bc.consolidated.cogs],
    ['Gross Profit', ...bc.rows.map((r) => r.grossProfit), bc.sharedRow.grossProfit, bc.unassignedRow.grossProfit, bc.consolidated.grossProfit],
    ['Direct Expenses', ...bc.rows.map((r) => r.directExpenses), bc.sharedRow.directExpenses, bc.unassignedRow.directExpenses, bc.consolidated.totalExpenses],
    ['Direct Losses', ...bc.rows.map((r) => r.directLosses), bc.sharedRow.directLosses, bc.unassignedRow.directLosses, bc.consolidated.totalLosses],
    ['Allocated Shared Overhead', ...bc.rows.map((r) => r.allocatedSharedTotal), -bc.consolidated.allocatedSharedTotal, 0, 0],
    ['Net Profit After Allocation', ...bc.rows.map((r) => r.netProfitAfterAllocation), bc.sharedRow.netProfitAfterAllocation, bc.unassignedRow.netProfitAfterAllocation, bc.consolidated.netProfit],
  ]);

  // 7. Inventory
  appendAoaSheet('7_Inventory', [
    ['Valuation Basis', report.section7Inventory.valuationNote],
    ['Total Units', report.section7Inventory.totalQty, 'Available', report.section7Inventory.availableQty, 'Reserved', report.section7Inventory.reservedQty],
    ['Purchase Cost Value', report.section7Inventory.totalCostValue, 'Selling Value', report.section7Inventory.totalSellingValue, 'Expected Margin', report.section7Inventory.expectedMarginAmount, 'Expected Margin %', report.section7Inventory.expectedMarginPct],
    ['Out-of-Stock Products', report.section7Inventory.outOfStockCount, 'Low-Stock Products', report.section7Inventory.lowStockCount],
    [],
    ['By Category', 'Qty', 'Reserved', 'Cost Value', 'Selling Value'],
    ...report.section7Inventory.byCategory.map((c) => [c.category, c.qty, c.reservedQty, c.costValue, c.sellingValue]),
    [],
    ['By Brand', 'Qty', 'Reserved', 'Cost Value', 'Selling Value'],
    ...report.section7Inventory.byBrand.map((b) => [b.label, b.qty, b.reservedQty, b.costValue, b.sellingValue]),
  ]);

  // 8. Pre-Orders
  appendAoaSheet('8_PreOrders', [
    ['Supplier Paid (Month)', report.section8PreOrders.supplierPaidInPeriod],
    ['Supplier Paid (Open POs)', report.section8PreOrders.supplierPaidForOpenOrders],
    ['Goods in Transit Value', report.section8PreOrders.goodsInTransitValue],
    ['Open Pre-Orders Count', report.section8PreOrders.openPreOrdersCount],
    ['Qty Still to Arrive', report.section8PreOrders.qtyStillToArrive],
    ['Customer Advances Held', report.section8PreOrders.customerAdvancesHeld],
    ['Customer Due on POs', report.section8PreOrders.customerDueOnPreOrders],
    ['Created in Month', report.section8PreOrders.createdInMonthCount],
    ['Received in Month', report.section8PreOrders.receivedInMonthCount],
    ['Delivered in Month', report.section8PreOrders.deliveredInMonthCount],
    ['Cancelled in Month', report.section8PreOrders.cancelledInMonthCount],
    [],
    ['Open Pre-Orders & Expected Arrivals'],
    ['PO #', 'Customer', 'Brand', 'Status', 'ETA', 'Remaining Qty', 'Advance Paid', 'Due Amount'],
    ...report.section8PreOrders.nextExpectedArrivals.map((a) => [a.preOrderNumber, a.customerName, a.subBrand, a.status, a.estimatedDeliveryDate, a.remainingQty, a.advancePaid, a.dueAmount]),
  ]);

  // 9. Receivables & Payables
  const rp = report.section9ReceivablesPayables;
  appendAoaSheet('9_Receivables_Pay', [
    ['Customer Due Total', rp.customerDueTotal, 'Orders Due', rp.customerDueOrderTotal, 'Pre-Orders Due', rp.customerDuePreOrderTotal],
    ['0-30 Days', rp.customerDueAging.bucket0_30, '31-60 Days', rp.customerDueAging.bucket31_60, '61-90 Days', rp.customerDueAging.bucket61_90, '90+ Days', rp.customerDueAging.bucket90Plus],
    [],
    ['Supplier Balances', 'Brand', 'Total Purchases', 'Total Paid', 'Outstanding Due'],
    ...rp.supplierBalances.map((s) => [s.name, s.subBrand, s.totalPurchases, s.totalPaid, s.outstandingDue]),
    [],
    ['Other Receivables', 'Type', 'Paid Date', 'Brand', 'Pending Amount', 'Status'],
    ...rp.otherReceivablesList.map((r) => [r.borrowerName, r.type, r.paidDate, r.subBrand, r.pendingAmount, r.status]),
  ]);

  // 10. Cash & Balances
  const cb = report.section10CashBalances;
  appendAoaSheet('10_Cash_Balances', [
    ['Cash Opening', cb.openingCash, 'Source', cb.openingLabel],
    ['Money In (Month)', cb.moneyIn],
    ['Money Out (Month)', cb.moneyOut],
    ['Expected Closing Cash', cb.expectedClosingCash],
    ['Actual Closing Cash', cb.actualClosingCash],
    ['Identity Difference', cb.closingDifference],
    ['Customer Advances Held', cb.customerAdvancesHeld],
    ['Own Cash (Closing - Advances)', cb.ownCash],
    ['Owner Investment Total', cb.ownerInvestmentTotal, 'Added in Month', cb.ownerInvestmentInMonth],
    [],
    ['Payment Accounts', 'Account No', 'Brand', 'Current Balance', 'Pending Settlement'],
    ...cb.accounts.map((a) => [a.platform, a.accountNo, a.subBrand, a.currentBalance, a.pendingSettlement]),
  ]);

  // 11. Brand Comparison
  appendAoaSheet('11_Brand_Compare', [
    ['Brand', 'Code', 'Orders', 'Pre-Orders', 'Sales Revenue', 'Other Income', 'COGS', 'Gross Profit', 'Direct Exp', 'Direct Loss', 'Shared Alloc', 'Net Profit', 'Inventory Val', 'Customer Due'],
    ...bc.rows.map((r) => [
      r.label,
      r.code,
      r.ordersCount,
      r.preOrdersCount,
      r.salesRevenue,
      r.manualIncome + r.preOrderOtherIncome,
      r.cogs,
      r.grossProfit,
      r.directExpenses,
      r.directLosses,
      r.allocatedSharedTotal,
      r.netProfitAfterAllocation,
      r.warehouseInventoryValue,
      r.customerDueReceivables,
    ]),
  ]);

  // 12. Verification
  appendAoaSheet('12_Verification', [
    ['Metric', 'Monthly Closing', 'Raw Recompute', 'Reference', 'Diff vs Raw', 'Status'],
    ...report.verification.rows.map((r) => [
      r.metric,
      r.summaryValue,
      r.rawValue,
      r.referenceValue ?? '',
      r.diffVsRaw,
      r.status,
    ]),
    [
      'Overview Cash Match',
      report.verification.overviewCashMatch.financeSummaryCash,
      report.verification.overviewCashMatch.overviewCash,
      report.verification.overviewCashMatch.overviewCash,
      report.verification.overviewCashMatch.diff,
      report.verification.overviewCashMatch.status,
    ],
    [],
    ['Accounting Assumptions'],
    ...report.assumptions.map((a) => [a]),
  ]);

  return { workbook: wb, sheetNames };
}

export async function exportMonthlyClosingExcel(
  report: MonthlyClosingReportData,
  meta: MonthlyExportMeta = { version: 1 }
): Promise<void> {
  const XLSX = await import('xlsx');
  const { workbook } = await buildMonthlyClosingWorkbook(report, meta);
  const suffix = report.isDraft ? 'DRAFT' : `v${meta.version}`;
  const scope = report.brandScope === 'ALL' ? 'Consolidated' : report.brandScope;
  XLSX.writeFile(workbook, `Monthly_Closing_${report.yearMonth}_${scope}_${suffix}.xlsx`);
}
