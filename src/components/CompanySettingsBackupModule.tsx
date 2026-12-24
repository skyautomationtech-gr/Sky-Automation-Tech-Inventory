import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  FolderTree,
  Loader2,
  Package,
  Receipt,
  RefreshCw,
  ShieldAlert,
  ShoppingBag,
  Tag,
  Truck,
  UserCheck,
  Users,
  History,
  Filter,
} from 'lucide-react';
import type { SubBrand } from '../types';
import { computeBackupFreshness } from '../utils/companySettingsHelpers';
import type { ExportFilterOptions } from '../utils/excelExport';

export interface CompanySettingsBackupModuleProps {
  isSuperAdmin: boolean;
  canViewProductCost: boolean;
  lastExportTime: string;
  lastBackupTs?: number | null;
  lastExportByType?: Record<string, string>;
  sellingBrands?: SubBrand[];
  exportingType: string | null;
  exportMessage: string | null;
  onRunExcelExport: (typeName: string, loaderFn: () => Promise<any>) => void;
  dataEpoch: number;
  isBumpingDataEpoch: boolean;
  dataEpochMessage: string | null;
  onForceBumpDataEpoch: () => void;
}

interface ExportCardItem {
  key: string;
  label: string;
  desc: string;
  format: 'CSV' | 'XLSX';
  icon: typeof Package;
  hasFilterBadge?: boolean;
  run: () => void;
}

export const CompanySettingsBackupModule: React.FC<CompanySettingsBackupModuleProps> = ({
  isSuperAdmin,
  canViewProductCost,
  lastExportTime,
  lastBackupTs = null,
  lastExportByType = {},
  sellingBrands = [],
  exportingType,
  exportMessage,
  onRunExcelExport,
  dataEpoch,
  isBumpingDataEpoch,
  dataEpochMessage,
  onForceBumpDataEpoch,
}) => {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [brandFilter, setBrandFilter] = useState('ALL');

  const freshness = useMemo(
    () => computeBackupFreshness(lastBackupTs),
    [lastBackupTs]
  );

  const activeFilter: ExportFilterOptions | undefined = useMemo(() => {
    if (!dateFrom && !dateTo && (!brandFilter || brandFilter === 'ALL')) {
      return undefined;
    }
    return {
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      subBrand: brandFilter !== 'ALL' ? brandFilter : undefined,
    };
  }, [dateFrom, dateTo, brandFilter]);

  const filterSummary = useMemo(() => {
    const parts: string[] = [];
    if (brandFilter !== 'ALL') parts.push(brandFilter);
    if (dateFrom && dateTo) parts.push(`${dateFrom} → ${dateTo}`);
    else if (dateFrom) parts.push(`From ${dateFrom}`);
    else if (dateTo) parts.push(`Until ${dateTo}`);
    return parts.join(' • ');
  }, [dateFrom, dateTo, brandFilter]);

  const salesCards: ExportCardItem[] = [
    {
      key: 'Orders',
      label: 'Orders',
      desc: 'Customer orders, status, payment & line items',
      format: 'XLSX',
      icon: ShoppingBag,
      hasFilterBadge: true,
      run: () =>
        onRunExcelExport('Orders', async () =>
          (await import('../utils/excelExport')).exportOrdersToExcel(activeFilter)
        ),
    },
    {
      key: 'Invoices',
      label: 'Invoices',
      desc: 'Issued invoices, due amounts & void status',
      format: 'XLSX',
      icon: Receipt,
      hasFilterBadge: true,
      run: () =>
        onRunExcelExport('Invoices', async () =>
          (await import('../utils/excelExport')).exportInvoicesToExcel(activeFilter)
        ),
    },
  ];

  const peopleCards: ExportCardItem[] = [
    {
      key: 'Customers',
      label: 'Customers',
      desc: 'Customer directory, order counts & lifetime value',
      format: 'XLSX',
      icon: Users,
      run: () =>
        onRunExcelExport('Customers', async () =>
          (await import('../utils/excelExport')).exportCustomersToExcel()
        ),
    },
    {
      key: 'Suppliers',
      label: 'Suppliers',
      desc: 'Vendor contacts, total purchases & dues',
      format: 'XLSX',
      icon: Truck,
      run: () =>
        onRunExcelExport('Suppliers', async () =>
          (await import('../utils/excelExport')).exportSuppliersToExcel()
        ),
    },
    {
      key: 'Users & Staff',
      label: 'Users/Staff',
      desc: 'Staff accounts, roles & brand access',
      format: 'XLSX',
      icon: UserCheck,
      run: () =>
        onRunExcelExport('Users & Staff', async () =>
          (await import('../utils/excelExport')).exportUsersToExcel()
        ),
    },
  ];

  const inventoryCards: ExportCardItem[] = [
    {
      key: 'Products (CSV)',
      label: 'Products CSV',
      desc: 'Flat UTF-8 CSV catalog with variant breakdown',
      format: 'CSV',
      icon: FileText,
      run: () =>
        onRunExcelExport('Products (CSV)', async () =>
          (await import('../utils/excelExport')).exportProductsToCSV(undefined, undefined, {
            includeCost: canViewProductCost,
          })
        ),
    },
    {
      key: 'Brands (CSV)',
      label: 'Brands CSV',
      desc: 'Product brand summary & stock counts',
      format: 'CSV',
      icon: Tag,
      run: () =>
        onRunExcelExport('Brands (CSV)', async () =>
          (await import('../utils/excelExport')).exportBrandsToCSV()
        ),
    },
    {
      key: 'Products',
      label: 'Products XLSX',
      desc: 'Multi-sheet workbook (Products + Variants)',
      format: 'XLSX',
      icon: Boxes,
      run: () =>
        onRunExcelExport('Products', async () =>
          (await import('../utils/excelExport')).exportProductsToExcel(undefined, {
            includeCost: canViewProductCost,
          })
        ),
    },
    {
      key: 'Stock Logs',
      label: 'Stock Logs',
      desc: 'Inventory in/out/adjustment audit trail',
      format: 'XLSX',
      icon: History,
      run: () =>
        onRunExcelExport('Stock Logs', async () =>
          (await import('../utils/excelExport')).exportStockLogsToExcel()
        ),
    },
    {
      key: 'Categories & Brands',
      label: 'Categories & Brands',
      desc: '3-level category tree & brand registry',
      format: 'XLSX',
      icon: FolderTree,
      run: () =>
        onRunExcelExport('Categories & Brands', async () =>
          (await import('../utils/excelExport')).exportCategoriesBrandsToExcel()
        ),
    },
  ];

  const freshnessStyle =
    freshness.level === 'danger'
      ? {
          bg: 'var(--color-danger-bg)',
          border: 'var(--color-danger-border)',
          text: 'var(--color-danger-text)',
          Icon: ShieldAlert,
          badge: lastBackupTs ? 'OVERDUE > 30D' : 'NEVER BACKED UP',
        }
      : freshness.level === 'warning'
        ? {
            bg: 'var(--color-warning-bg)',
            border: 'var(--color-warning-border)',
            text: 'var(--color-warning-text)',
            Icon: AlertTriangle,
            badge: 'OLDER THAN 7D',
          }
        : {
            bg: 'var(--color-success-bg)',
            border: 'var(--color-success-border)',
            text: 'var(--color-success-text)',
            Icon: CheckCircle2,
            badge: 'UP TO DATE',
          };

  const FreshIcon = freshnessStyle.Icon;

  const renderExportGroup = (
    title: string,
    subtitle: string,
    items: ExportCardItem[],
    columnsClass: string,
    extraHeader?: React.ReactNode
  ) => (
    <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3.5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-2.5 border-b" style={{ borderColor: 'var(--color-border-subtle)' }}>
        <div>
          <h4 className="text-xs font-black uppercase tracking-wider" style={{ color: 'var(--color-text-primary)' }}>
            {title}
          </h4>
          <p className="cs-help mt-0.5">{subtitle}</p>
        </div>
        {extraHeader}
      </div>

      <div className={`grid gap-3 ${columnsClass}`}>
        {items.map((item) => {
          const Icon = item.icon;
          const isRunning = exportingType === item.key;
          const lastAt = lastExportByType[item.key] || 'Never';

          return (
            <button
              key={item.key}
              type="button"
              onClick={item.run}
              disabled={exportingType !== null}
              className="cs-sub-surface cs-glass-card-hover rounded-xl p-3.5 text-left flex flex-col justify-between gap-3 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
            >
              <div className="flex items-start justify-between gap-2">
                <div
                  className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border"
                  style={{
                    backgroundColor: 'var(--color-surface-card)',
                    borderColor: 'var(--color-border-subtle)',
                    color: 'var(--color-gold-accent)',
                  }}
                >
                  {isRunning ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Icon size={15} />
                  )}
                </div>

                <span
                  className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold border shrink-0 whitespace-nowrap"
                  style={
                    item.format === 'CSV'
                      ? {
                          backgroundColor: 'var(--color-success-bg)',
                          borderColor: 'var(--color-success-border)',
                          color: 'var(--color-success-text)',
                        }
                      : {
                          backgroundColor: 'var(--color-surface-card)',
                          borderColor: 'var(--color-border-primary)',
                          color: 'var(--color-text-secondary)',
                        }
                  }
                >
                  {item.format}
                </span>
              </div>

              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                    {isRunning ? `Exporting ${item.label}...` : item.label}
                  </span>
                  {item.hasFilterBadge && activeFilter && (
                    <span
                      className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--color-info-bg)',
                        borderColor: 'var(--color-info-border)',
                        color: 'var(--color-info-text)',
                      }}
                    >
                      Filtered
                    </span>
                  )}
                </div>
                <p className="text-[11px] leading-snug" style={{ color: 'var(--color-text-muted)' }}>
                  {item.desc}
                </p>
              </div>

              {isRunning ? (
                <div className="cs-progress-track">
                  <div className="cs-progress-bar" />
                </div>
              ) : (
                <div
                  className="flex items-center justify-between gap-2 pt-2 border-t text-[10px] font-mono tabular-nums"
                  style={{ borderColor: 'var(--color-border-subtle)', color: 'var(--color-text-muted)' }}
                >
                  <span className="inline-flex items-center gap-1 truncate">
                    <Clock size={11} className="shrink-0" />
                    <span className="truncate">{lastAt}</span>
                  </span>
                  <Download size={12} className="shrink-0" style={{ color: 'var(--color-text-secondary)' }} />
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="space-y-4 cs-module-enter">
      {/* Compact Module Header Card */}
      <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="cs-module-header flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
              style={{
                backgroundColor: 'var(--color-surface-card-hover)',
                borderColor: 'var(--color-border-subtle)',
                color: 'var(--color-gold-accent)',
              }}
            >
              <Download size={17} />
            </div>
            <div className="min-w-0">
              <span className="text-[10px] font-mono font-bold uppercase tracking-widest block" style={{ color: 'var(--color-gold-accent)' }}>
                SECTION 7 • DATA BACKUP &amp; EXPORT
              </span>
              <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                Data Backup &amp; Excel Export
              </h3>
              <p className="cs-help mt-0.5">
                Download clean CSV or Excel (.xlsx) backups locally with formatted dates and headers.
              </p>
            </div>
          </div>
        </div>

        {/* Last Backup Freshness Card */}
        <div
          className="rounded-xl p-3.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          style={{
            backgroundColor: freshnessStyle.bg,
            borderColor: freshnessStyle.border,
            color: freshnessStyle.text,
          }}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <FreshIcon size={17} className="shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-extrabold">Last Backup</span>
                <span
                  className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border whitespace-nowrap"
                  style={{ borderColor: freshnessStyle.border }}
                >
                  {freshnessStyle.badge}
                </span>
              </div>
              <p className="text-[11px] mt-0.5 tabular-nums opacity-95">
                {freshness.label} &middot; Timestamp: <span className="font-mono font-bold">{lastExportTime}</span>
              </p>
            </div>
          </div>
        </div>

        {/* Prominent Export Everything Hero Card */}
        <div
          className="cs-sub-surface rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border"
          style={{ borderColor: 'var(--color-border-primary)' }}
        >
          <div className="flex items-start gap-3.5 min-w-0">
            <div
              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 border"
              style={{
                backgroundColor: 'var(--color-surface-card)',
                borderColor: 'var(--color-gold-accent)',
                color: 'var(--color-gold-accent)',
              }}
            >
              <FileSpreadsheet size={20} />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h4 className="text-sm font-black" style={{ color: 'var(--color-text-primary)' }}>
                  Export Everything
                </h4>
                <span
                  className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md border whitespace-nowrap"
                  style={{
                    backgroundColor: 'var(--color-surface-card)',
                    borderColor: 'var(--color-border-primary)',
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  XLSX • 7 Sheets
                </span>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--color-text-muted)' }}>
                Combined workbook containing Products, Orders, Invoices, Customers, Suppliers, Stock Logs, and Users. Last run:{' '}
                <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--color-text-secondary)' }}>
                  {lastExportByType['All Collections (Multi-Sheet)'] || 'Never'}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() =>
              onRunExcelExport('All Collections (Multi-Sheet)', async () =>
                (await import('../utils/excelExport')).exportEverythingWorkbook({
                  includeCost: canViewProductCost,
                })
              )
            }
            disabled={exportingType !== null}
            className="cs-btn-primary shrink-0 px-5"
          >
            {exportingType === 'All Collections (Multi-Sheet)' ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Download size={14} />
            )}
            <span>
              {exportingType === 'All Collections (Multi-Sheet)'
                ? 'Exporting Everything...'
                : 'Export Everything (.xlsx)'}
            </span>
          </button>
        </div>

        {/* Active Export Progress Bar & Feedback Message */}
        {exportingType && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono" style={{ color: 'var(--color-text-secondary)' }}>
              <span>Generating {exportingType}...</span>
              <span>Preparing download</span>
            </div>
            <div className="cs-progress-track">
              <div className="cs-progress-bar" />
            </div>
          </div>
        )}

        {exportMessage && (
          <div
            className="rounded-xl px-3.5 py-2.5 border text-xs font-semibold flex items-center gap-2"
            style={
              exportMessage.includes('failed')
                ? {
                    backgroundColor: 'var(--color-danger-bg)',
                    borderColor: 'var(--color-danger-border)',
                    color: 'var(--color-danger-text)',
                  }
                : {
                    backgroundColor: 'var(--color-success-bg)',
                    borderColor: 'var(--color-success-border)',
                    color: 'var(--color-success-text)',
                  }
            }
          >
            {exportMessage.includes('failed') ? (
              <ShieldAlert size={14} className="shrink-0" />
            ) : (
              <CheckCircle2 size={14} className="shrink-0 cs-check-pop" />
            )}
            <span>{exportMessage}</span>
          </div>
        )}
      </div>

      {/* Group 1: Sales (with optional client-side Date & Brand filter) */}
      {renderExportGroup(
        'Sales',
        'Orders and Invoices exports. Optional date & brand filters apply locally after reading existing data (0 extra Firestore queries).',
        salesCards,
        'grid-cols-1 sm:grid-cols-2',
        <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase" style={{ color: 'var(--color-text-muted)' }}>
          <Filter size={12} />
          <span>{filterSummary || 'All Dates & Brands'}</span>
        </div>
      )}

      {/* Optional Sales Filter Controls Strip */}
      <div className="cs-glass-card rounded-2xl px-4 py-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="cs-label" htmlFor="cs-export-from">From Date (Optional)</label>
            <input
              id="cs-export-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="cs-input font-mono"
            />
          </div>
          <div>
            <label className="cs-label" htmlFor="cs-export-to">To Date (Optional)</label>
            <input
              id="cs-export-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="cs-input font-mono"
            />
          </div>
          <div>
            <label className="cs-label" htmlFor="cs-export-brand">Sub-Brand Filter</label>
            <select
              id="cs-export-brand"
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
              className="cs-input font-semibold"
            >
              <option value="ALL">All Sub-Brands</option>
              {sellingBrands.map((sb) => (
                <option key={sb.shortCode} value={sb.shortCode}>
                  {sb.name} ({sb.shortCode})
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!activeFilter}
              onClick={() => {
                setDateFrom('');
                setDateTo('');
                setBrandFilter('ALL');
              }}
              className="cs-btn-secondary w-full"
            >
              Reset Filter
            </button>
          </div>
        </div>
        <span className="cs-help mt-2">
          Applies to <strong style={{ color: 'var(--color-text-secondary)' }}>Orders</strong> and <strong style={{ color: 'var(--color-text-secondary)' }}>Invoices</strong> exports client-side inside existing queries.
        </span>
      </div>

      {/* Group 2: People */}
      {renderExportGroup(
        'People',
        'Customer records, supplier ledgers, and staff account directories.',
        peopleCards,
        'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
      )}

      {/* Group 3: Inventory */}
      {renderExportGroup(
        'Inventory',
        'Product catalog spreadsheets, brand summaries, stock movement logs, and category hierarchy.',
        inventoryCards,
        'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
      )}

      {/* Compact Maintenance Card */}
      <div className="cs-glass-card rounded-2xl px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-extrabold" style={{ color: 'var(--color-text-primary)' }}>
              Maintenance
            </span>
            <span
              className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold tabular-nums border whitespace-nowrap"
              style={{
                backgroundColor: 'var(--color-surface-card-hover)',
                borderColor: 'var(--color-border-primary)',
                color: 'var(--color-text-secondary)',
              }}
            >
              Epoch {dataEpoch}
            </span>
          </div>
          <p className="cs-help">
            Clear local caches &amp; IndexedDB across all signed-in devices.
          </p>
          {dataEpochMessage && (
            <p
              className="pt-1 text-xs font-semibold"
              style={{
                color: dataEpochMessage.startsWith('Failed:')
                  ? 'var(--color-danger-text)'
                  : 'var(--color-success-text)',
              }}
            >
              {dataEpochMessage}
            </p>
          )}
        </div>

        {isSuperAdmin && (
          <button
            type="button"
            onClick={onForceBumpDataEpoch}
            disabled={isBumpingDataEpoch}
            className="cs-btn-secondary shrink-0"
          >
            <RefreshCw size={13} className={isBumpingDataEpoch ? 'animate-spin' : ''} />
            <span>{isBumpingDataEpoch ? 'Updating...' : 'Force all devices to clear cache'}</span>
          </button>
        )}
      </div>
    </div>
  );
};
