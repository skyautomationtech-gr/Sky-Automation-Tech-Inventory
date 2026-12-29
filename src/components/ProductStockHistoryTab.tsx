import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import {
  History,
  Loader2,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  SlidersHorizontal,
  RefreshCw,
  Package,
  User,
  FileText,
} from 'lucide-react';
import { Product, StockLog } from '../types';
import { getProductStockHistoryPage } from '../firebase/db';
import { formatDhakaDateTime } from '../utils/dhakaDate';
import { formatVariantLabel } from '../utils/productVariants';

export type StockHistoryFilterType = 'all' | 'in' | 'out' | 'adjustment';

interface ProductStockHistoryTabProps {
  product: Product;
  isSuperAdmin: boolean;
}

const PAGE_SIZE = 30;

function getMovementBadgeMeta(log: StockLog): {
  label: string;
  className: string;
  filterGroup: Exclude<StockHistoryFilterType, 'all'>;
} {
  const reasonLower = String(log.reason || '').toLowerCase();
  const isPreOrderReceive =
    reasonLower.includes('pre-order') && (reasonLower.includes('receiv') || reasonLower.includes('stock in'));

  if (isPreOrderReceive) {
    return {
      label: 'Pre-order receive',
      className: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
      filterGroup: 'in',
    };
  }

  switch (log.type) {
    case 'in':
      return {
        label: 'Stock In',
        className: 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]',
        filterGroup: 'in',
      };
    case 'return_restock':
      return {
        label: 'Return',
        className: 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]',
        filterGroup: 'in',
      };
    case 'cancellation_restock':
      return {
        label: 'Cancel restock',
        className: 'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]',
        filterGroup: 'in',
      };
    case 'sale':
      return {
        label: 'Sale',
        className: 'bg-violet-500/15 text-violet-600 dark:text-violet-300 border-violet-400/30',
        filterGroup: 'out',
      };
    case 'out':
      return {
        label: 'Stock Out',
        className: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
        filterGroup: 'out',
      };
    case 'adjustment':
    default:
      return {
        label: 'Adjustment',
        className: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
        filterGroup: 'adjustment',
      };
  }
}

function resolveVariantText(log: StockLog, product: Product): string {
  if (log.variantId && Array.isArray(product.variants)) {
    const matched = product.variants.find((v) => v && v.id === log.variantId);
    if (matched) return formatVariantLabel(matched);
  }
  const matchParen = String(log.productName || '').match(/\(([^()]+)\)\s*$/);
  if (matchParen && matchParen[1]) {
    return matchParen[1].trim();
  }
  return '';
}

function resolveReferenceParts(log: StockLog): string[] {
  const parts: string[] = [];
  if (log.refNo) parts.push(String(log.refNo).trim());
  if (log.supplierName) parts.push(`Supplier: ${String(log.supplierName).trim()}`);
  if (log.preOrderId && !String(log.refNo || '').includes(log.preOrderId)) {
    parts.push(`PO: ${log.preOrderId}`);
  }
  return parts.filter(Boolean);
}

export default function ProductStockHistoryTab({
  product,
  isSuperAdmin,
}: ProductStockHistoryTabProps) {
  const [logs, setLogs] = useState<StockLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<any | null>(null);
  const [indexMissing, setIndexMissing] = useState(false);
  const [error, setError] = useState('');
  const [filterType, setFilterType] = useState<StockHistoryFilterType>('all');
  const activeProductIdRef = useRef(product.id);

  // Guard: never query or render for non-Super Admin roles
  const loadFirstPage = useCallback(
    async (forceRefresh: boolean = false) => {
      if (!isSuperAdmin || !product.id) return;
      const reqProductId = product.id;
      activeProductIdRef.current = reqProductId;
      setLoading(true);
      setError('');
      setIndexMissing(false);
      try {
        const res = await getProductStockHistoryPage({
          productId: reqProductId,
          pageSize: PAGE_SIZE,
          cursor: null,
          forceRefresh,
        });
        if (activeProductIdRef.current !== reqProductId) return;
        if (res.indexMissing) {
          setLogs([]);
          setHasMore(false);
          setNextCursor(null);
          setIndexMissing(true);
          setError('Stock history needs an index');
        } else if (res.error) {
          setLogs([]);
          setHasMore(false);
          setNextCursor(null);
          setError(res.error);
        } else {
          setLogs(res.items);
          setHasMore(res.hasMore);
          setNextCursor(res.nextCursor);
        }
      } catch (err: any) {
        if (activeProductIdRef.current !== reqProductId) return;
        setLogs([]);
        setHasMore(false);
        setNextCursor(null);
        setError(err?.message || 'Failed to load stock history');
      } finally {
        if (activeProductIdRef.current === reqProductId) {
          setLoading(false);
        }
      }
    },
    [isSuperAdmin, product.id]
  );

  useEffect(() => {
    setFilterType('all');
    if (isSuperAdmin && product.id) {
      void loadFirstPage(false);
    }
  }, [isSuperAdmin, product.id, loadFirstPage]);

  const handleLoadMore = async () => {
    if (!isSuperAdmin || !hasMore || !nextCursor || loadingMore) return;
    const reqProductId = product.id;
    setLoadingMore(true);
    setError('');
    try {
      const res = await getProductStockHistoryPage({
        productId: reqProductId,
        pageSize: PAGE_SIZE,
        cursor: nextCursor,
      });
      if (activeProductIdRef.current !== reqProductId) return;
      if (res.indexMissing) {
        setIndexMissing(true);
        setError('Stock history needs an index');
      } else if (res.error) {
        setError(res.error);
      } else {
        setLogs((prev) => {
          const seen = new Set(prev.map((l) => l.id));
          return [...prev, ...res.items.filter((l) => !seen.has(l.id))];
        });
        setHasMore(res.hasMore);
        setNextCursor(res.nextCursor);
      }
    } catch (err: any) {
      if (activeProductIdRef.current !== reqProductId) return;
      setError(err?.message || 'Failed to load more stock history');
    } finally {
      if (activeProductIdRef.current === reqProductId) {
        setLoadingMore(false);
      }
    }
  };

  const summary = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    let lastTimestamp: number | null = null;
    for (const log of logs) {
      const q = Number(log.qty) || 0;
      if (q > 0) totalIn += q;
      else if (q < 0) totalOut += Math.abs(q);
      if (typeof log.timestamp === 'number' && Number.isFinite(log.timestamp)) {
        if (lastTimestamp === null || log.timestamp > lastTimestamp) {
          lastTimestamp = log.timestamp;
        }
      }
    }
    return {
      count: logs.length,
      totalIn,
      totalOut,
      net: totalIn - totalOut,
      lastTimestamp,
    };
  }, [logs]);

  const filteredLogs = useMemo(() => {
    if (filterType === 'all') return logs;
    return logs.filter((log) => getMovementBadgeMeta(log).filterGroup === filterType);
  }, [logs, filterType]);

  if (!isSuperAdmin) return null;

  const filterTabs: Array<{ id: StockHistoryFilterType; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'in', label: 'In' },
    { id: 'out', label: 'Out' },
    { id: 'adjustment', label: 'Adjustment' },
  ];

  return (
    <div className="space-y-3.5">
      {/* Compact Summary Bar (computed from loaded rows only) */}
      <div className="sm-glass-card rounded-2xl p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <History size={15} className="text-gold-500 shrink-0" />
            <span className="text-xs font-bold text-[var(--color-text-primary)]">Stock Movement Summary</span>
            <span className="text-[11px] text-[var(--color-text-muted)] font-medium">
              (based on {summary.count} loaded {summary.count === 1 ? 'row' : 'rows'})
            </span>
          </div>
          <button
            type="button"
            onClick={() => loadFirstPage(true)}
            disabled={loading}
            className="sm-btn-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[var(--color-surface-muted)]/60 hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] border border-[var(--color-border-subtle)] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)] rounded-xl px-3 py-2">
            <p className="text-[10.5px] font-semibold text-[var(--color-text-muted)]">Total In</p>
            <p className="text-sm font-mono font-black text-[var(--color-success-text)] mt-0.5 tabular-nums">
              +{summary.totalIn.toLocaleString()}
            </p>
          </div>
          <div className="bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)] rounded-xl px-3 py-2">
            <p className="text-[10.5px] font-semibold text-[var(--color-text-muted)]">Total Out</p>
            <p className="text-sm font-mono font-black text-[var(--color-danger-text)] mt-0.5 tabular-nums">
              -{summary.totalOut.toLocaleString()}
            </p>
          </div>
          <div className="bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)] rounded-xl px-3 py-2">
            <p className="text-[10.5px] font-semibold text-[var(--color-text-muted)]">Net Change</p>
            <p
              className={`text-sm font-mono font-black mt-0.5 tabular-nums ${
                summary.net > 0
                  ? 'text-[var(--color-success-text)]'
                  : summary.net < 0
                  ? 'text-[var(--color-danger-text)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {summary.net > 0 ? `+${summary.net.toLocaleString()}` : summary.net.toLocaleString()}
            </p>
          </div>
          <div className="bg-[var(--color-surface-muted)]/45 border border-[var(--color-border-subtle)] rounded-xl px-3 py-2">
            <p className="text-[10.5px] font-semibold text-[var(--color-text-muted)]">Last Movement</p>
            <p className="text-xs font-mono font-bold text-[var(--color-text-primary)] mt-1 truncate tabular-nums">
              {summary.lastTimestamp ? formatDhakaDateTime(summary.lastTimestamp) : '—'}
            </p>
          </div>
        </div>
      </div>

      {/* Client-side Type Filter (0 extra reads) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex bg-[var(--color-surface-muted)]/55 p-1 rounded-xl border border-[var(--color-border-subtle)]">
          {filterTabs.map((tab) => {
            const active = filterType === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterType(tab.id)}
                className={`sm-btn-press px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  active
                    ? 'bg-gold-500 text-dark-bg shadow-xs'
                    : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] font-mono text-[var(--color-text-muted)] tabular-nums">
          Showing {filteredLogs.length} of {logs.length} • Asia/Dhaka
        </span>
      </div>

      {/* Content states */}
      {loading ? (
        <div className="sm-glass-card rounded-2xl p-4 space-y-2.5" aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="sm-skeleton h-9 w-full rounded-lg" />
          ))}
        </div>
      ) : indexMissing ? (
        <div className="py-8 px-4 flex flex-col items-center justify-center gap-2 bg-[var(--color-warning-bg)] rounded-2xl border border-[var(--color-warning-border)] text-[var(--color-warning-text)] text-center">
          <AlertTriangle size={22} />
          <p className="text-sm font-bold">Stock history needs an index</p>
          <p className="text-xs opacity-85 max-w-md">
            The composite Firestore index for stockLogs (productId ASC, timestamp DESC) is required. No fallback scan was performed.
          </p>
        </div>
      ) : error ? (
        <div className="py-8 px-4 flex flex-col items-center justify-center gap-2 bg-[var(--color-danger-bg)] rounded-2xl border border-[var(--color-danger-border)] text-[var(--color-danger-text)] text-center">
          <AlertTriangle size={20} />
          <p className="text-xs font-bold">{error}</p>
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="sm-glass-card py-10 px-4 text-center rounded-2xl space-y-1.5">
          <Package size={24} className="mx-auto text-[var(--color-text-disabled)]" />
          <p className="text-sm font-semibold text-[var(--color-text-primary)]">
            {logs.length === 0 ? 'No stock history yet' : 'No movements match this filter'}
          </p>
          <p className="text-xs text-[var(--color-text-muted)]">
            {logs.length === 0
              ? 'Stock In, Out, Sales, Returns, and Adjustments for this product will appear here.'
              : 'Switch the filter above to view other loaded movements.'}
          </p>
        </div>
      ) : (
        <div className="sm-glass-card rounded-2xl overflow-hidden">
          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto max-h-[460px] overflow-y-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 backdrop-blur-md">
                <tr className="bg-[var(--color-table-header-bg)]/95 border-b border-[var(--color-border-subtle)] text-[10.5px] font-semibold text-[var(--color-table-header-text)]">
                  <th className="py-2.5 px-3 font-bold whitespace-nowrap">Date &amp; Time</th>
                  <th className="py-2.5 px-2.5 font-bold whitespace-nowrap">Type</th>
                  <th className="py-2.5 px-2.5 font-bold">Variant</th>
                  <th className="py-2.5 px-2.5 font-bold text-right whitespace-nowrap">Qty</th>
                  <th className="py-2.5 px-2.5 font-bold text-right whitespace-nowrap">Before → After</th>
                  <th className="py-2.5 px-2.5 font-bold">By</th>
                  <th className="py-2.5 px-3 font-bold">Reference / Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-subtle)] text-xs text-[var(--color-text-secondary)]">
                {filteredLogs.map((log) => {
                  const badge = getMovementBadgeMeta(log);
                  const qtyNum = Number(log.qty) || 0;
                  const variantText = resolveVariantText(log, product);
                  const refParts = resolveReferenceParts(log);
                  return (
                    <tr key={log.id} className="hover:bg-[var(--color-table-row-hover)] transition-colors align-top">
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--color-text-muted)] whitespace-nowrap tabular-nums">
                        {formatDhakaDateTime(log.timestamp)}
                      </td>
                      <td className="py-2.5 px-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.className}`}
                        >
                          {qtyNum > 0 ? (
                            <ArrowDownLeft size={10} />
                          ) : qtyNum < 0 ? (
                            <ArrowUpRight size={10} />
                          ) : (
                            <SlidersHorizontal size={10} />
                          )}
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-2.5 text-[var(--color-text-primary)] max-w-[160px]">
                        {variantText ? (
                          <span className="font-medium break-words">{variantText}</span>
                        ) : (
                          <span className="text-[var(--color-text-disabled)]">—</span>
                        )}
                      </td>
                      <td
                        className={`py-2.5 px-2.5 text-right font-mono font-black whitespace-nowrap tabular-nums ${
                          qtyNum > 0
                            ? 'text-[var(--color-success-text)]'
                            : qtyNum < 0
                            ? 'text-[var(--color-danger-text)]'
                            : 'text-[var(--color-text-secondary)]'
                        }`}
                      >
                        {qtyNum > 0 ? `+${qtyNum}` : qtyNum}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono text-[11px] text-[var(--color-text-muted)] whitespace-nowrap tabular-nums">
                        {log.beforeQty ?? 0} → <span className="font-bold text-[var(--color-text-primary)]">{log.afterQty ?? 0}</span>
                      </td>
                      <td className="py-2.5 px-2.5 text-[var(--color-text-primary)] whitespace-nowrap">
                        <span className="font-semibold">{log.userName || '—'}</span>
                      </td>
                      <td className="py-2.5 px-3 max-w-[240px]">
                        {refParts.length > 0 && (
                          <p className="text-[11px] font-mono text-[var(--color-text-secondary)] break-all">
                            {refParts.join(' • ')}
                          </p>
                        )}
                        {log.reason && (
                          <p className="text-[11px] text-[var(--color-text-muted)] leading-snug break-words">
                            {log.reason}
                          </p>
                        )}
                        {refParts.length === 0 && !log.reason && (
                          <span className="text-[var(--color-text-disabled)]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden divide-y divide-[var(--color-border-subtle)]">
            {filteredLogs.map((log) => {
              const badge = getMovementBadgeMeta(log);
              const qtyNum = Number(log.qty) || 0;
              const variantText = resolveVariantText(log, product);
              const refParts = resolveReferenceParts(log);
              return (
                <div key={log.id} className="p-3 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <p className="font-mono text-[11px] text-[var(--color-text-muted)] mt-1 tabular-nums">
                        {formatDhakaDateTime(log.timestamp)}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`font-mono font-black text-sm tabular-nums ${
                          qtyNum > 0
                            ? 'text-[var(--color-success-text)]'
                            : qtyNum < 0
                            ? 'text-[var(--color-danger-text)]'
                            : 'text-[var(--color-text-secondary)]'
                        }`}
                      >
                        {qtyNum > 0 ? `+${qtyNum}` : qtyNum}
                      </p>
                      <p className="font-mono text-[11px] text-[var(--color-text-muted)] tabular-nums">
                        {log.beforeQty ?? 0} → <span className="font-bold text-[var(--color-text-primary)]">{log.afterQty ?? 0}</span>
                      </p>
                    </div>
                  </div>

                  {variantText && (
                    <p className="text-[11px] font-semibold text-[var(--color-text-primary)] bg-[var(--color-surface-muted)]/55 px-2 py-1 rounded-lg border border-[var(--color-border-subtle)] inline-block max-w-full break-words">
                      {variantText}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-[var(--color-text-secondary)]">
                    <span className="inline-flex items-center gap-1 font-medium">
                      <User size={11} className="text-[var(--color-text-muted)]" />
                      {log.userName || '—'}
                    </span>
                    {refParts.length > 0 && (
                      <span className="inline-flex items-center gap-1 font-mono text-[var(--color-text-muted)] break-all">
                        <FileText size={11} className="shrink-0" />
                        {refParts.join(' • ')}
                      </span>
                    )}
                  </div>

                  {log.reason && (
                    <p className="text-[11px] text-[var(--color-text-muted)] leading-snug break-words">
                      {log.reason}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Load More Pagination */}
      {hasMore && !loading && !indexMissing && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={handleLoadMore}
            disabled={loadingMore}
            className="sm-btn-press inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-xs font-bold cursor-pointer disabled:opacity-60 shadow-xs"
          >
            {loadingMore && <Loader2 size={13} className="animate-spin" />}
            <span>{loadingMore ? 'Loading more…' : `Load more (${PAGE_SIZE} per page)`}</span>
          </button>
        </div>
      )}
    </div>
  );
}
