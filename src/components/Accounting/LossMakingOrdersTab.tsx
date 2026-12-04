import React, { useState, useEffect, useMemo } from 'react';
import { ShoppingBag, Search, Info } from 'lucide-react';
import { UserProfile, Order, Product, SubBrand } from '../../types';
import { getOrders, getProducts } from '../../firebase/db';
import { matchesGlobalBrandFilter } from '../../utils/subBrands';
import { resolveOrderLineUnitCost } from '../../utils/brandAccounting';
import { SubBrandBadge } from '../PreOrders/PreOrderStatusBadge';

interface LossMakingOrdersTabProps {
  user: UserProfile;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
}

export const LossMakingOrdersTab: React.FC<LossMakingOrdersTabProps> = ({
  subBrands,
  globalBrandFilter,
}) => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([getOrders({ limitCount: 400 }), getProducts(true)])
      .then(([ordList, prodList]) => {
        if (!active) return;
        setOrders(ordList || []);
        setProducts(prodList || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    (products || []).forEach((p) => {
      if (p?.id) map.set(p.id, p);
    });
    return map;
  }, [products]);

  const lossOrders = useMemo(() => {
    return (orders || [])
      .map((o) => {
        if (!o || o.status === 'Returned/Cancelled') return null;
        const saleAmount = Number(o?.totalAmount) || 0;
        const items = Array.isArray(o?.items) ? o.items : [];
        const cogsAmount = items.reduce(
          (sum, item) => sum + resolveOrderLineUnitCost(item, productMap) * (Number(item?.qty) || 1),
          0
        );
        const loss = Math.round((cogsAmount - saleAmount) * 100) / 100;
        if (loss <= 0.01) return null;
        return {
          order: o,
          saleAmount,
          cogsAmount: Math.round(cogsAmount * 100) / 100,
          loss,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [orders, productMap]);

  const filtered = lossOrders.filter((item) => {
    if (globalBrandFilter && !matchesGlobalBrandFilter(item.order?.subBrand, globalBrandFilter)) {
      return false;
    }
    if (!searchTerm) return true;
    const q = searchTerm.toLowerCase();
    return (
      (item.order?.id || '').toLowerCase().includes(q) ||
      (item.order?.customerName || '').toLowerCase().includes(q) ||
      (item.order?.customerPhone || '').toLowerCase().includes(q)
    );
  });

  const totalLoss = filtered.reduce((sum, item) => sum + Math.max(0, item.loss), 0);

  return (
    <div className="space-y-5">
      {/* Slim Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShoppingBag size={18} className="text-orange-600" />
            লোকসানি অর্ডার ট্র্যাকার (Loss-Making Orders · COGS Memo)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            যেসব অর্ডারে পণ্যের ক্রয়মূল্যের (COGS) চেয়ে বিক্রয়মূল্য কম হয়েছে
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="অর্ডার আইডি বা গ্রাহক খুঁজুন..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-orange-500"
          />
        </div>
      </div>

      {/* Memo Clarity Banner */}
      <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 flex items-start gap-2.5">
        <Info size={16} className="text-indigo-500 shrink-0 mt-0.5" />
        <span>
          <strong>Memo Only (Already Included in Profit):</strong> Because{' '}
          <code>Gross Profit = Sales Revenue − COGS</code> already subtracts full product cost, any order loss shown here is automatically deducted from profit. Do not manually re-enter these in <em>Company Losses</em>.
        </span>
      </div>

      {/* Summary Card */}
      <div className="bg-orange-50/50 dark:bg-orange-950/20 border border-orange-200/80 dark:border-orange-900/60 p-4 rounded-xl flex items-center justify-between">
        <div>
          <div className="text-xs font-semibold text-orange-800 dark:text-orange-300">
            মোট অর্ডার লোকসান (Total Order COGS Loss · Memo)
          </div>
          <div className="text-2xl font-black font-mono text-orange-700 dark:text-orange-400 mt-0.5 tabular-nums">
            ৳{totalLoss.toLocaleString()}
          </div>
        </div>
        <div className="text-xs font-bold text-orange-900 dark:text-orange-200 bg-orange-200/60 dark:bg-orange-900/40 px-2.5 py-1 rounded-lg tabular-nums">
          {filtered.length} টি লোকসানি অর্ডার
        </div>
      </div>

      {/* Table */}
      <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-2xs">
        {filtered.length === 0 ? (
          <div className="text-center py-12 text-xs text-slate-400 dark:text-slate-500 bg-slate-50/50 dark:bg-slate-900/40">
            কোনো লোকসানি অর্ডার পাওয়া যায়নি (০ টি)
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 uppercase font-bold border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-4 py-3">অর্ডার নং</th>
                  <th className="px-4 py-3">গ্রাহকের নাম ও ফোন</th>
                  <th className="px-4 py-3">ব্র্যান্ড</th>
                  <th className="px-4 py-3 text-right">বিক্রয়মূল্য (৳)</th>
                  <th className="px-4 py-3 text-right">ক্রয়মূল্য / COGS (৳)</th>
                  <th className="px-4 py-3 text-right">লোকসান (৳)</th>
                  <th className="px-4 py-3">স্ট্যাটাস</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                {filtered.map((item, idx) => (
                  <tr key={item.order?.id || idx} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                    <td className="px-4 py-3 font-mono font-bold text-slate-800 dark:text-slate-200">
                      {item.order?.id
                        ? item.order.id.length > 10
                          ? `${item.order.id.slice(0, 10)}...`
                          : item.order.id
                        : '-'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900 dark:text-white">
                        {item.order?.customerName || 'Walk-in Customer'}
                      </div>
                      {item.order?.customerPhone && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                          {item.order.customerPhone}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <SubBrandBadge subBrand={item.order?.subBrand} subBrands={subBrands} />
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                      ৳{(item.saleAmount || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                      ৳{(item.cogsAmount || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-black text-rose-600 dark:text-rose-400 tabular-nums">
                      -৳{(item.loss || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                        {item.order?.status || 'Completed'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
