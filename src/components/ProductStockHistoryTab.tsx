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
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
      filterGroup: 'in',
    };
  }

  switch (log.type) {
    case 'in':
      return {
        label: 'Stock In',
        className: 'bg-teal-50 text-teal-700 border-teal-200/80',
        filterGroup: 'in',
      };
    case 'return_restock':
      return {
        label: 'Return',
        className: 'bg-sky-50 text-sky-700 border-sky-200/80',
        filterGroup: 'in',
      };
    case 'cancellation_restock':
      return {
        label: 'Cancel restock',
        className: 'bg-cyan-50 text-cyan-700 border-cyan-200/80',
        filterGroup: 'in',
      };
    case 'sale':
      return {
        label: 'Sale',
        className: 'bg-indigo-50 text-indigo-700 border-indigo-200/80',
        filterGroup: 'out',
      };
    case 'out':
      return {
        label: 'Stock Out',
        className: 'bg-rose-50 text-rose-700 border-rose-200/80',
        filterGroup: 'out',
      };
    case 'adjustment':
    default:
      return {
        label: 'Adjustment',
        className: 'bg-amber-50 text-amber-800 border-amber-200/80',
        filterGroup: 'adjustment',
      };
  }
}

function resolveVariantText(log: StockLog, product: Product): string {
  if (log.variantId && Array.isArray(product.variants)) {
    const matched = product.variants.find((v) => v.id === log.variantId);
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
      setLoading(false);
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
    setLoadingMore(false);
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
    <div className="space-y-4">
      {/* Compact Summary Bar (computed from loaded rows only) */}
      <div className="bg-slate-50/80 backdrop-blur-sm border border-slate-200/80 rounded-2xl p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <History size={15} className="text-teal-600 shrink-0" />
            <span className="text-xs font-bold text-slate-800">Stock Movement Summary</span>
            <span className="text-[11px] text-slate-500 font-medium">
              (based on {summary.count} loaded {summary.count === 1 ? 'row' : 'rows'})
            </span>
          </div>
          <button
            type="button"
            onClick={() => loadFirstPage(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="bg-white/90 border border-slate-200/70 rounded-xl px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total In</p>
            <p className="text-sm font-mono font-black text-teal-700 mt-0.5">
              +{summary.totalIn.toLocaleString()}
            </p>
          </div>
          <div className="bg-white/90 border border-slate-200/70 rounded-xl px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Out</p>
            <p className="text-sm font-mono font-black text-rose-600 mt-0.5">
              -{summary.totalOut.toLocaleString()}
            </p>
          </div>
          <div className="bg-white/90 border border-slate-200/70 rounded-xl px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Net Change</p>
            <p
              className={`text-sm font-mono font-black mt-0.5 ${
                summary.net > 0
                  ? 'text-teal-700'
                  : summary.net < 0
                  ? 'text-rose-600'
                  : 'text-slate-700'
              }`}
            >
              {summary.net > 0 ? `+${summary.net.toLocaleString()}` : summary.net.toLocaleString()}
            </p>
          </div>
          <div className="bg-white/90 border border-slate-200/70 rounded-xl px-3 py-2">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Last Movement</p>
            <p className="text-xs font-mono font-bold text-slate-800 mt-1 truncate">
              {summary.lastTimestamp ? formatDhakaDateTime(summary.lastTimestamp) : '—'}
            </p>
          </div>
        </div>
      </div>

      {/* Client-side Type Filter (0 extra reads) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200/70">
          {filterTabs.map((tab) => {
            const active = filterType === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterType(tab.id)}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] font-mono text-slate-400">
          Showing {filteredLogs.length} of {logs.length} • Asia/Dhaka
        </span>
      </div>

      {/* Content states */}
      {loading ? (
        <div className="py-12 flex flex-col items-center justify-center gap-2 bg-slate-50/70 rounded-2xl border border-slate-200/70 text-slate-500">
          <Loader2 size={20} className="animate-spin text-teal-600" />
          <p className="text-xs font-semibold">Loading stock history…</p>
        </div>
      ) : indexMissing ? (
        <div className="py-8 px-4 flex flex-col items-center justify-center gap-2 bg-amber-50/80 rounded-2xl border border-amber-200 text-amber-900 text-center">
          <AlertTriangle size={22} className="text-amber-600" />
          <p className="text-sm font-bold">Stock history needs an index</p>
          <p className="text-xs text-amber-800/80 max-w-md">
            The composite Firestore index for stockLogs (productId ASC, timestamp DESC) is required. No fallback scan was performed.
          </p>
        </div>
      ) : error ? (
        <div className="py-8 px-4 flex flex-col items-center justify-center gap-2 bg-rose-50/80 rounded-2xl border border-rose-200 text-rose-800 text-center">
          <AlertTriangle size={20} className="text-rose-500" />
          <p className="text-xs font-bold">{error}</p>
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="py-10 px-4 text-center bg-slate-50/70 rounded-2xl border border-slate-200/70 space-y-1.5">
          <Package size={22} className="mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">
            {logs.length === 0 ? 'No stock history yet' : 'No movements match this filter'}
          </p>
          <p className="text-xs text-slate-400">
            {logs.length === 0
              ? 'Stock In, Out, Sales, Returns, and Adjustments for this product will appear here.'
              : 'Switch the filter above to view other loaded movements.'}
          </p>
        </div>
      ) : (
        <div className="bg-white/90 backdrop-blur-sm rounded-2xl border border-slate-200/80 overflow-hidden shadow-2xs">
          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200/70 text-[10px] font-mono uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-3 font-bold whitespace-nowrap">Date &amp; Time</th>
                  <th className="py-2.5 px-2.5 font-bold whitespace-nowrap">Type</th>
                  <th className="py-2.5 px-2.5 font-bold">Variant</th>
                  <th className="py-2.5 px-2.5 font-bold text-right whitespace-nowrap">Qty</th>
                  <th className="py-2.5 px-2.5 font-bold text-right whitespace-nowrap">Before → After</th>
                  <th className="py-2.5 px-2.5 font-bold">By</th>
                  <th className="py-2.5 px-3 font-bold">Reference / Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs text-slate-700">
                {filteredLogs.map((log) => {
                  const badge = getMovementBadgeMeta(log);
                  const qtyNum = Number(log.qty) || 0;
                  const variantText = resolveVariantText(log, product);
                  const refParts = resolveReferenceParts(log);
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/70 transition-colors align-top">
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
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
                      <td className="py-2.5 px-2.5 text-slate-700 max-w-[160px]">
                        {variantText ? (
                          <span className="font-medium break-words">{variantText}</span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      <td
                        className={`py-2.5 px-2.5 text-right font-mono font-black whitespace-nowrap ${
                          qtyNum > 0
                            ? 'text-teal-700'
                            : qtyNum < 0
                            ? 'text-rose-600'
                            : 'text-slate-600'
                        }`}
                      >
                        {qtyNum > 0 ? `+${qtyNum}` : qtyNum}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {log.beforeQty ?? 0} → <span className="font-bold text-slate-900">{log.afterQty ?? 0}</span>
                      </td>
                      <td className="py-2.5 px-2.5 text-slate-700 whitespace-nowrap">
                        <span className="font-semibold">{log.userName || '—'}</span>
                      </td>
                      <td className="py-2.5 px-3 max-w-[240px]">
                        {refParts.length > 0 && (
                          <p className="text-[11px] font-mono text-slate-600 break-all">
                            {refParts.join(' • ')}
                          </p>
                        )}
                        {log.reason && (
                          <p className="text-[11px] text-slate-500 leading-snug break-words">
                            {log.reason}
                          </p>
                        )}
                        {refParts.length === 0 && !log.reason && (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden divide-y divide-slate-100">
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
                      <p className="font-mono text-[11px] text-slate-500 mt-1">
                        {formatDhakaDateTime(log.timestamp)}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`font-mono font-black text-sm ${
                          qtyNum > 0
                            ? 'text-teal-700'
                            : qtyNum < 0
                            ? 'text-rose-600'
                            : 'text-slate-600'
                        }`}
                      >
                        {qtyNum > 0 ? `+${qtyNum}` : qtyNum}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {log.beforeQty ?? 0} → <span className="font-bold text-slate-900">{log.afterQty ?? 0}</span>
                      </p>
                    </div>
                  </div>

                  {variantText && (
                    <p className="text-[11px] font-semibold text-slate-700 bg-slate-50 px-2 py-1 rounded-lg border border-slate-100 inline-block max-w-full break-words">
                      {variantText}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-slate-600">
                    <span className="inline-flex items-center gap-1 font-medium">
                      <User size={11} className="text-slate-400" />
                      {log.userName || '—'}
                    </span>
                    {refParts.length > 0 && (
                      <span className="inline-flex items-center gap-1 font-mono text-slate-500 break-all">
                        <FileText size={11} className="text-slate-400 shrink-0" />
                        {refParts.join(' • ')}
                      </span>
                    )}
                  </div>

                  {log.reason && (
                    <p className="text-[11px] text-slate-500 leading-snug break-words">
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
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 shadow-xs"
          >
            {loadingMore && <Loader2 size={13} className="animate-spin" />}
            <span>{loadingMore ? 'Loading more…' : `Load more (${PAGE_SIZE} per page)`}</span>
          </button>
        </div>
      )}
    </div>
  );
}
