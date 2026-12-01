import React, { useState, useEffect } from 'react';
import { Plus, Trash2, Briefcase, Calendar, CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { UserProfile, InvestmentEntry, SubBrand, CompanySettings } from '../../types';
import { getInvestments, addInvestment, deleteInvestment } from '../../firebase/db';
import { SHARED_ACCOUNTING_TAG, getSellingSubBrands } from '../../utils/subBrands';
import { SubBrandBadge } from '../PreOrders/PreOrderStatusBadge';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { AccountingBrandSelect } from './AccountingBrandSelect';
import { classifyAccountingBrand, getAccountingDefaultBrand, UNASSIGNED_LEGACY_TAG } from '../../utils/brandAccounting';

interface InvestmentsTabProps {
  user: UserProfile;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

export const InvestmentsTab: React.FC<InvestmentsTabProps> = ({ user, subBrands, companySettings, globalBrandFilter }) => {
  const defaultBrand = React.useMemo(
    () => getAccountingDefaultBrand(globalBrandFilter, subBrands, companySettings),
    [globalBrandFilter, subBrands, companySettings]
  );
  const sellingBrands = React.useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );
  const [investments, setInvestments] = useState<InvestmentEntry[]>([]);
  const [brandFilter, setBrandFilter] = useState<string>('ALL');
  const [showForm, setShowForm] = useState(false);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => getDhakaIsoDate());
  const [note, setNote] = useState('ব্যবসায়িক মূলধন বিনিয়োগ');
  const [subBrand, setSubBrand] = useState<string>(defaultBrand);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    setSubBrand(defaultBrand);
    if (globalBrandFilter && globalBrandFilter !== 'ALL' && globalBrandFilter !== 'LEGACY_SAT') {
      setBrandFilter(globalBrandFilter);
    } else if (globalBrandFilter === 'LEGACY_SAT') {
      setBrandFilter(UNASSIGNED_LEGACY_TAG);
    } else {
      setBrandFilter('ALL');
    }
  }, [defaultBrand, globalBrandFilter]);

  const loadInvestments = async () => {
    const list = await getInvestments().catch(() => []);
    setInvestments(list || []);
  };

  useEffect(() => {
    loadInvestments();
  }, []);

  const filteredInvestments = (investments || []).filter((i) => {
    if (brandFilter === 'ALL') return true;
    return classifyAccountingBrand(i?.subBrand, subBrands, companySettings) === brandFilter;
  });

  const totalInvested = filteredInvestments.reduce((s, i) => s + (Number(i?.amount) || 0), 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(amount);
    if (isNaN(num) || num <= 0) {
      setNotification({ type: 'error', message: 'সঠিক টাকার পরিমাণ দিন' });
      return;
    }

    if (!subBrand || !subBrand.trim()) {
      setNotification({ type: 'error', message: 'ব্র্যান্ড বা Shared (all brands) নির্বাচন করুন' });
      return;
    }

    setIsSubmitting(true);
    try {
      await addInvestment({
        amount: num,
        date,
        note: note.trim(),
        subBrand: subBrand.trim(),
        subBrandId: subBrand.trim(),
        createdBy: user?.name || 'Admin',
        createdAt: Date.now()
      });
      setAmount('');
      setNote('ব্যবসায়িক মূলধন বিনিয়োগ');
      setSubBrand(defaultBrand);
      setShowForm(false);
      setNotification({ type: 'success', message: 'মূলধন বিনিয়োগ সফলভাবে সংরক্ষণ করা হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
      await loadInvestments();
    } catch (err: any) {
      setNotification({ type: 'error', message: err?.message || 'মূলধন সংরক্ষণ করতে সমস্যা হয়েছে' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetId) return;
    try {
      await deleteInvestment(deleteTargetId);
      setInvestments(prev => prev.filter(i => i.id !== deleteTargetId));
      setDeleteTargetId(null);
      setNotification({ type: 'success', message: 'মূলধন রেকর্ড মুছে ফেলা হয়েছে।' });
      setTimeout(() => setNotification(null), 4000);
    } catch (err: any) {
      setNotification({ type: 'error', message: 'মুছে ফেলা যায়নি: ' + (err?.message || 'Error') });
    }
  };

  return (
    <div className="space-y-5">
      {/* Toast Notification */}
      {notification && (
        <div className={`p-4 rounded-xl flex items-center justify-between gap-3 text-sm font-semibold transition-all ${
          notification.type === 'success' 
            ? 'bg-emerald-50 border border-emerald-200 text-emerald-800' 
            : 'bg-rose-50 border border-rose-200 text-rose-800'
        }`}>
          <div className="flex items-center gap-2">
            {notification.type === 'success' ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
            <span>{notification.message}</span>
          </div>
          <button onClick={() => setNotification(null)} className="p-1 hover:bg-black/5 rounded cursor-pointer">
            <X size={16} />
          </button>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTargetId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-sm w-full shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <Trash2 size={24} />
            </div>
            <div className="text-center space-y-1">
              <h3 className="text-base font-bold text-slate-900">মূলধন রেকর্ড মুছে ফেলবেন?</h3>
              <p className="text-xs text-slate-500">এই রেকর্ডটি স্থায়ীভাবে মুছে ফেলা হবে।</p>
            </div>
            <div className="flex gap-2 pt-2">
              <button
                onClick={() => setDeleteTargetId(null)}
                className="flex-1 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                onClick={handleConfirmDelete}
                className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition cursor-pointer shadow-xs"
              >
                মুছে ফেলুন
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Briefcase size={18} className="text-amber-500" />
            মূলধন ও বিনিয়োগ লেজার (Capital & Investments)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">মালিক ও অংশীদারদের ব্যবসায়িক মূলধন বিনিয়োগের পূর্ণাঙ্গ রেকর্ড</p>
        </div>

        <button
          onClick={() => setShowForm(!showForm)}
          className="self-start sm:self-auto px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-xl transition cursor-pointer flex items-center gap-2 shadow-xs"
        >
          <Plus size={15} /> + নতুন মূলধন যোগ করুন
        </button>
      </div>

      {/* Summary Card */}
      <div className="bg-amber-50/50 border border-amber-200/80 p-4 rounded-xl flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-amber-800">মোট মূলধন বিনিয়োগ (Total Capital)</div>
          <div className="text-2xl font-black font-mono text-amber-700 mt-0.5 tabular-nums">৳{totalInvested.toLocaleString()}</div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white border border-amber-200 rounded-xl text-xs font-semibold text-slate-700"
          >
            <option value="ALL">All Brands</option>
            {sellingBrands.map((sb) => (
              <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode})</option>
            ))}
            <option value={SHARED_ACCOUNTING_TAG}>Shared (All Brands)</option>
            <option value={UNASSIGNED_LEGACY_TAG}>Unassigned (Legacy)</option>
          </select>
          <div className="text-xs font-bold text-amber-900 bg-amber-200/60 px-2.5 py-1 rounded-lg">
            {filteredInvestments.length} টি এন্ট্রি
          </div>
        </div>
      </div>

      {/* Add Form */}
      {showForm && (
        <form onSubmit={handleSubmit} className="bg-slate-50 border border-slate-200 p-5 rounded-2xl space-y-4 shadow-2xs">
          <div className="text-xs font-bold text-slate-800 uppercase tracking-wider">নতুন মূলধন বিনিয়োগ এন্ট্রি ফরম</div>
          
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">টাকার পরিমাণ (৳) *</label>
              <input 
                type="number"
                step="any"
                required
                placeholder="0.00"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 text-xs text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">বিনিয়োগের তারিখ *</label>
              <input 
                type="date"
                required
                value={date}
                onChange={e => setDate(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 text-xs text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <AccountingBrandSelect
              value={subBrand}
              onChange={setSubBrand}
              subBrands={subBrands}
              companySettings={companySettings}
              label="সাব-ব্র্যান্ড / খাত *"
            />

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">বিবরণ / নোট</label>
              <input 
                type="text"
                placeholder="যেমন: ব্যাংক ডিপোজিট বা ওনার্স ইকুইটি..."
                value={note}
                onChange={e => setNote(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 text-xs text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button 
              type="button" 
              onClick={() => setShowForm(false)} 
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200/60 rounded-xl cursor-pointer"
            >
              বাতিল
            </button>
            <button 
              type="submit" 
              disabled={isSubmitting} 
              className="px-5 py-2 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-xl shadow-xs transition cursor-pointer"
            >
              {isSubmitting ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      )}

      {/* Table */}
      <div className="border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
        {(filteredInvestments.length === 0) ? (
          <div className="text-center py-12 text-xs text-slate-400 bg-slate-50/50">
            কোনো মূলধন এন্ট্রি পাওয়া যায়নি (০ টি রেকর্ড)
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase font-bold border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">তারিখ</th>
                  <th className="px-4 py-3">সাব-ব্র্যান্ড</th>
                  <th className="px-4 py-3">বিবরণ / নোট</th>
                  <th className="px-4 py-3 text-right">টাকার পরিমাণ (৳)</th>
                  <th className="px-4 py-3">এন্ট্রি করেছেন</th>
                  <th className="px-4 py-3 text-center">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredInvestments.map((inv) => (
                  <tr key={inv?.id} className="hover:bg-slate-50/80 transition">
                    <td className="px-4 py-3 font-medium text-slate-700">{inv?.date || '-'}</td>
                    <td className="px-4 py-3">
                      <SubBrandBadge subBrand={inv?.subBrand} subBrands={subBrands} />
                    </td>
                    <td className="px-4 py-3 text-slate-800 font-medium">{inv?.note || 'ব্যবসায়িক মূলধন'}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-amber-700 tabular-nums">
                      ৳{(Number(inv?.amount) || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-slate-500">{inv?.createdBy || 'Admin'}</td>
                    <td className="px-4 py-3 text-center">
                      <button
                        onClick={() => setDeleteTargetId(inv?.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                        title="মুছে ফেলুন"
                      >
                        <Trash2 size={15} />
                      </button>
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
