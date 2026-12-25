import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Clock,
  Pencil,
  Plus,
  Power,
  Sliders,
  Truck,
  Wallet,
} from 'lucide-react';
import type {
  FinAccount,
  FinAutoPostingFlags,
  FinCourier,
  FinCourierDeliveryType,
  FinNumberDisplayFormat,
  FinSettings,
  UserProfile,
} from '../../types';
import {
  getDefaultFinSettings,
  getFinAccounts,
  getFinCouriers,
  getFinSettings,
  saveFinSettings,
  upsertFinCourier,
} from '../../finance/finDb';
import { formatBDTAmount, formatDigits } from '../../finance/format';
import { Badge, Button, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';
import { formatCountDisplay } from './finUiKit';

interface FinanceSettingsViewProps {
  user: UserProfile;
  onNavigate: (tab: FinanceTabId) => void;
}

const AUTO_POSTING_META: Array<{
  key: keyof FinAutoPostingFlags;
  label: string;
  description: string;
}> = [
  {
    key: 'salesPayments',
    label: 'বিক্রয়ের পেমেন্ট',
    description: 'নিশ্চিত অর্ডারের বিক্রয়, খরচ ও আদায়ের হিসাব স্বয়ংক্রিয়ভাবে পোস্ট হবে।',
  },
  {
    key: 'advances',
    label: 'প্রি-অর্ডার অগ্রিম',
    description: 'নতুন প্রি-অর্ডার অগ্রিম ও ফেরত গ্রাহকের অগ্রিম খাতে পোস্ট হবে।',
  },
  {
    key: 'courierSettlement',
    label: 'কুরিয়ার সেটেলমেন্ট',
    description: 'বাইরের কুরিয়ারের COD জমা, ফি ও বকেয়া সমন্বয়ের হিসাব পোস্ট হবে।',
  },
  {
    key: 'supplierPayments',
    label: 'সরবরাহকারীর পেমেন্ট',
    description: 'প্রি-অর্ডারে সরবরাহকারীকে দেওয়া পেমেন্ট পরিশোধকারী অ্যাকাউন্ট থেকে পোস্ট হবে।',
  },
];

export const FinanceSettingsView: React.FC<FinanceSettingsViewProps> = ({
  user,
  onNavigate,
}) => {
  const { showToast } = useToast();
  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [couriers, setCouriers] = useState<FinCourier[]>([]);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Switch Confirmation Modal (prevents accidental toggling of Auto-Posting)
  const [pendingSwitchKey, setPendingSwitchKey] = useState<keyof FinAutoPostingFlags | null>(null);

  // Add/Edit Courier Modal
  const [courierModalOpen, setCourierModalOpen] = useState(false);
  const [editingCourier, setEditingCourier] = useState<FinCourier | null>(null);
  const [cName, setCName] = useState('');
  const [cCoverage, setCCoverage] = useState('');
  const [cDeliveryType, setCDeliveryType] = useState<FinCourierDeliveryType>('external_courier');
  const [cSettlementAccId, setCSettlementAccId] = useState('city_bank');
  const [cSaving, setCSaving] = useState(false);
  const [cError, setCError] = useState<string | null>(null);

  const loadAll = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [loadedSettings, loadedCouriers, loadedAccounts] = await Promise.all([
          getFinSettings({ forceRefresh }),
          getFinCouriers({ forceRefresh }),
          getFinAccounts({ forceRefresh }),
        ]);
        setSettings(loadedSettings);
        setCouriers(loadedCouriers);
        setAccounts(loadedAccounts);
      } catch (err: any) {
        const msg = err?.message || 'সেটিংস লোড করা যায়নি।';
        setErrorMsg(msg);
        showToast(msg, 'error');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const numFmt = settings.numberFormat;

  const accountNameById = (id: string) =>
    accounts.find((a) => a.id === id)?.name ||
    (id === 'city_bank' ? 'City Bank' : id === 'cash_in_hand' ? 'ক্যাশ ড্রয়ার (বন্ধ)' : id);

  const handleNumberFormatChange = async (nextFormat: FinNumberDisplayFormat) => {
    if (nextFormat === settings.numberFormat || savingSettings) return;
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const saved = await saveFinSettings({ numberFormat: nextFormat }, user);
      setSettings(saved);
      showToast(
        nextFormat === 'bn'
          ? 'সংখ্যা প্রদর্শন বাংলায় সংরক্ষণ হয়েছে।'
          : 'সংখ্যা প্রদর্শন ইংরেজিতে সংরক্ষণ হয়েছে।',
        'success'
      );
    } catch (err: any) {
      const msg = err?.message || 'সংখ্যা ফরম্যাট সংরক্ষণ করা যায়নি।';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleConfirmToggleAutoPosting = async () => {
    if (!pendingSwitchKey || savingSettings) return;
    const key = pendingSwitchKey;
    const meta = AUTO_POSTING_META.find((m) => m.key === key);
    const nextVal = !settings.autoPosting[key];
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const saved = await saveFinSettings({ autoPosting: { [key]: nextVal } }, user);
      setSettings(saved);
      setPendingSwitchKey(null);
      showToast(
        `${meta?.label || key} ${nextVal ? 'চালু' : 'বন্ধ'} করা হয়েছে।`,
        'success'
      );
    } catch (err: any) {
      const msg = err?.message || 'সুইচের অবস্থা পরিবর্তন করা যায়নি।';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaleRecognitionChange = async (nextPoint: 'confirmation' | 'delivered') => {
    if ((settings.saleRecognitionPoint || 'confirmation') === nextPoint || savingSettings) return;
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const saved = await saveFinSettings({ saleRecognitionPoint: nextPoint }, user);
      setSettings(saved);
      showToast(
        nextPoint === 'confirmation'
          ? 'বিক্রয় স্বীকৃতি: অর্ডার নিশ্চিত হলে সংরক্ষণ হয়েছে।'
          : 'বিক্রয় স্বীকৃতি: ডেলিভারি হলে সংরক্ষণ হয়েছে।',
        'success'
      );
    } catch (err: any) {
      const msg = err?.message || 'বিক্রয় স্বীকৃতির সময় সংরক্ষণ করা যায়নি।';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleThresholdDaysChange = async (days: number) => {
    if (savingSettings) return;
    const clamped = Math.max(1, Math.min(90, Math.round(days || 7)));
    if ((settings.courierUnsettledThresholdDays ?? 7) === clamped) return;
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const saved = await saveFinSettings({ courierUnsettledThresholdDays: clamped }, user);
      setSettings(saved);
      showToast(
        `কুরিয়ার বিলম্ব সতর্কতা ${formatCountDisplay(clamped, numFmt)} দিনে সংরক্ষণ হয়েছে।`,
        'success'
      );
    } catch (err: any) {
      const msg = err?.message || 'সতর্কতার সময়সীমা সংরক্ষণ করা যায়নি।';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDefaultCashAccountChange = async (nextAccId: string) => {
    if (!nextAccId || nextAccId === 'cash_in_hand' || savingSettings) return;
    if ((settings.defaultCashAccountId || 'city_bank') === nextAccId) return;
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const saved = await saveFinSettings({ defaultCashAccountId: nextAccId }, user);
      setSettings(saved);
      showToast(`নগদ পেমেন্ট এখন ${accountNameById(nextAccId)}-এ জমা হবে।`, 'success');
    } catch (err: any) {
      const msg = err?.message || 'নগদ পেমেন্ট অ্যাকাউন্ট সংরক্ষণ করা যায়নি।';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const openCourierModal = (courier: FinCourier | null) => {
    setEditingCourier(courier);
    setCName(courier?.name || '');
    setCCoverage(courier?.coverageNote || '');
    setCDeliveryType(courier?.deliveryType || 'external_courier');
    const rawAcc = courier?.defaultSettlementAccountId || 'city_bank';
    setCSettlementAccId(rawAcc === 'cash_in_hand' ? 'city_bank' : rawAcc);
    setCError(null);
    setCourierModalOpen(true);
  };

  const handleSaveCourier = async (e: React.FormEvent) => {
    e.preventDefault();
    setCError(null);
    if (!cName.trim()) {
      setCError('কুরিয়ারের নাম লেখা বাধ্যতামূলক।');
      return;
    }
    setCSaving(true);
    try {
      await upsertFinCourier(
        {
          id: editingCourier?.id,
          name: cName,
          coverageNote: cCoverage,
          deliveryType: cDeliveryType,
          defaultSettlementAccountId: cSettlementAccId,
          active: editingCourier?.active ?? true,
        },
        user
      );
      setCourierModalOpen(false);
      showToast(
        `${cName.trim()} ${editingCourier ? 'হালনাগাদ' : 'যোগ'} করা হয়েছে।`,
        'success'
      );
      await loadAll(true);
    } catch (err: any) {
      const msg = err?.message || 'কুরিয়ার সংরক্ষণ করা যায়নি।';
      setCError(msg);
      showToast(msg, 'error');
    } finally {
      setCSaving(false);
    }
  };

  const handleToggleCourierActive = async (courier: FinCourier) => {
    setErrorMsg(null);
    try {
      await upsertFinCourier(
        {
          id: courier.id,
          name: courier.name,
          coverageNote: courier.coverageNote,
          deliveryType: courier.deliveryType,
          defaultSettlementAccountId: courier.defaultSettlementAccountId,
          active: !courier.active,
        },
        user
      );
      showToast(
        `${courier.name} ${courier.active ? 'বন্ধ' : 'চালু'} করা হয়েছে।`,
        'success'
      );
      await loadAll(true);
    } catch (err: any) {
      const msg = err?.message || 'কুরিয়ারের অবস্থা পরিবর্তন করা যায়নি।';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const eligibleBankMfsAccounts = accounts.filter(
    (a) => a.id !== 'cash_in_hand' && a.active !== false
  );

  const pendingMeta = pendingSwitchKey
    ? AUTO_POSTING_META.find((m) => m.key === pendingSwitchKey)
    : null;
  const pendingNextEnabled = pendingSwitchKey ? !settings.autoPosting[pendingSwitchKey] : false;

  return (
    <div className="space-y-3.5">
      <FinanceHeaderBar
        activeTab="fin_settings"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadAll(true)}
        numberFormat={numFmt}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 fin-enter">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Top Row: Number Format + Auto-Posting Switches */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {/* Section 1: সংখ্যা প্রদর্শন */}
        <section className="fin-glass-card rounded-2xl p-3.5 space-y-3 fin-enter">
          <div className="flex items-center gap-2">
            <Sliders size={15} className="text-[#D4AF37] shrink-0" />
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
              সংখ্যা প্রদর্শন
            </h2>
          </div>

          <p className="text-[12px] text-slate-600 dark:text-slate-400">
            Finance পাতায় টাকার অঙ্ক কীভাবে দেখাবে বেছে নিন। ইনপুটে বাংলা ও ইংরেজি দুই ধরনের সংখ্যাই লেখা যাবে।
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleNumberFormatChange('bn')}
              className={`fin-btn-motion p-3 rounded-xl border text-left cursor-pointer ${
                numFmt === 'bn'
                  ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                  : 'border-slate-200/80 dark:border-slate-800 bg-white/60 dark:bg-slate-950/40 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-900 dark:text-white">
                  বাংলা ডিজিট
                </span>
                {numFmt === 'bn' && <Badge variant="gold" size="xs">চালু</Badge>}
              </div>
              <div className="mt-1.5 text-[18px] font-bold tabular-nums text-slate-900 dark:text-white">
                {formatBDTAmount(1234.5, 'bn')}
              </div>
            </button>

            <button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleNumberFormatChange('en')}
              className={`fin-btn-motion p-3 rounded-xl border text-left cursor-pointer ${
                numFmt === 'en'
                  ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                  : 'border-slate-200/80 dark:border-slate-800 bg-white/60 dark:bg-slate-950/40 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-900 dark:text-white">
                  ইংরেজি ডিজিট
                </span>
                {numFmt === 'en' && <Badge variant="gold" size="xs">চালু</Badge>}
              </div>
              <div className="mt-1.5 text-[18px] font-bold tabular-nums text-slate-900 dark:text-white">
                {formatBDTAmount(1234.5, 'en')}
              </div>
            </button>
          </div>
        </section>

        {/* Section 2: স্বয়ংক্রিয় হিসাব পোস্টিং */}
        <section className="fin-glass-card rounded-2xl p-3.5 space-y-2.5 fin-enter fin-enter-d1">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
              স্বয়ংক্রিয় হিসাব পোস্টিং
            </h2>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50/75 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/60 rounded-lg px-2.5 py-1.5">
            <AlertTriangle size={12} className="shrink-0" />
            <span>বন্ধ থাকলে Finance-এ নতুন এন্ট্রি আসবে না।</span>
          </div>

          <div className="divide-y divide-slate-100/80 dark:divide-slate-800/70">
            {AUTO_POSTING_META.map((item) => {
              const enabled = settings.autoPosting[item.key];
              return (
                <div
                  key={item.key}
                  className="py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
                      {item.label}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                      {item.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingSettings || loading}
                    onClick={() => setPendingSwitchKey(item.key)}
                    aria-pressed={enabled}
                    aria-label={`${item.label} ${enabled ? 'চালু আছে' : 'বন্ধ আছে'}`}
                    className={`fin-btn-motion px-3 py-1 rounded-lg text-[11px] font-bold shrink-0 cursor-pointer border ${
                      enabled
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {enabled ? 'চালু' : 'বন্ধ'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Section 3: হিসাব নিয়ম ও সতর্কতা */}
      <section className="fin-glass-card rounded-2xl p-3.5 space-y-3 fin-enter fin-enter-d2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
            হিসাব নিয়ম ও সতর্কতা
          </h2>
          <Badge variant="gold" size="xs">
            {(settings.saleRecognitionPoint || 'confirmation') === 'confirmation'
              ? 'অর্ডার নিশ্চিত হলে'
              : 'ডেলিভারি হলে'}
          </Badge>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 items-start">
          {/* বিক্রয় স্বীকৃতির সময় */}
          <div className="space-y-2">
            <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
              বিক্রয় স্বীকৃতির সময়
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              কখন একটি অর্ডারের আয় ও খরচ হিসাবে যুক্ত হবে তা বেছে নিন।
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaleRecognitionChange('confirmation')}
                className={`fin-btn-motion p-3 rounded-xl border text-left cursor-pointer ${
                  (settings.saleRecognitionPoint || 'confirmation') === 'confirmation'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                    : 'border-slate-200/80 dark:border-slate-800 bg-white/60 dark:bg-slate-950/40 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900 dark:text-white">
                    অর্ডার নিশ্চিত হলে
                  </span>
                  {(settings.saleRecognitionPoint || 'confirmation') === 'confirmation' && (
                    <Badge variant="gold" size="xs">চালু</Badge>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  অর্ডার নিশ্চিত হওয়ার সাথে সাথে বিক্রি ও খরচ পোস্ট হবে।
                </p>
              </button>

              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaleRecognitionChange('delivered')}
                className={`fin-btn-motion p-3 rounded-xl border text-left cursor-pointer ${
                  settings.saleRecognitionPoint === 'delivered'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                    : 'border-slate-200/80 dark:border-slate-800 bg-white/60 dark:bg-slate-950/40 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900 dark:text-white">
                    ডেলিভারি হলে
                  </span>
                  {settings.saleRecognitionPoint === 'delivered' && (
                    <Badge variant="gold" size="xs">চালু</Badge>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  ডেলিভারি সম্পন্ন না হওয়া পর্যন্ত প্রাপ্ত টাকা অগ্রিম হিসেবে থাকবে।
                </p>
              </button>
            </div>
          </div>

          {/* নগদ পেমেন্ট অ্যাকাউন্ট ও কুরিয়ার বিলম্ব সতর্কতা */}
          <div className="space-y-2.5">
            <div className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-2.5">
              <div className="space-y-0.5 max-w-xs">
                <div className="text-[13px] font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Wallet size={13} className="text-[#D4AF37]" />
                  <span>নগদ পেমেন্ট কোন অ্যাকাউন্টে জমা</span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  নগদ হিসেবে নেওয়া পেমেন্ট সরাসরি এই অ্যাকাউন্টে জমা হবে।
                </p>
              </div>
              <select
                value={
                  settings.defaultCashAccountId && settings.defaultCashAccountId !== 'cash_in_hand'
                    ? settings.defaultCashAccountId
                    : 'city_bank'
                }
                disabled={savingSettings}
                onChange={(e) => void handleDefaultCashAccountChange(e.target.value)}
                aria-label="নগদ পেমেন্ট কোন অ্যাকাউন্টে জমা"
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100"
              >
                {eligibleBankMfsAccounts.length > 0 ? (
                  eligibleBankMfsAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                      {acc.currentBalance < 0 ? ' (ঋণাত্মক)' : ''}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="city_bank">City Bank</option>
                    <option value="bkash">bKash</option>
                    <option value="nagad">Nagad</option>
                  </>
                )}
              </select>
            </div>

            <div className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-2.5">
              <div className="space-y-0.5 max-w-xs">
                <div className="text-[13px] font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Clock size={13} className="text-[#D4AF37]" />
                  <span>কুরিয়ার বিলম্ব সতর্কতা</span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  ডেলিভারির পর এত দিন পেরিয়ে গেলে কুরিয়ারের টাকা বাকি হিসেবে সতর্ক করবে।
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5">
                {[3, 5, 7, 14].map((d) => {
                  const active = (settings.courierUnsettledThresholdDays ?? 7) === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      disabled={savingSettings}
                      onClick={() => void handleThresholdDaysChange(d)}
                      className={`fin-btn-motion px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer tabular-nums ${
                        active
                          ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {formatDigits(String(d), numFmt)} দিন
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 4: কুরিয়ার তালিকা */}
      <section className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d3">
        <div className="px-3.5 py-2.5 border-b border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Truck size={15} className="text-[#D4AF37] shrink-0" />
            <div>
              <h2 className="text-[15px] font-semibold text-slate-900 dark:text-white">
                কুরিয়ার তালিকা ({formatCountDisplay(couriers.length, numFmt)})
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                নিজস্ব ডেলিভারি ও বাইরের কুরিয়ারের সেটিংস পরিচালনা করুন।
              </p>
            </div>
          </div>
          <Button
            variant="primary"
            size="xs"
            onClick={() => openCourierModal(null)}
            leftIcon={<Plus size={13} />}
            className="fin-btn-motion"
          >
            কুরিয়ার যোগ করুন
          </Button>
        </div>

        {loading ? (
          <div className="p-4 space-y-2.5 animate-pulse">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="h-10 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
            ))}
          </div>
        ) : couriers.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Truck size={24} className="text-slate-400" />}
              title="এখনো কোনো কুরিয়ার যোগ করা হয়নি"
              description="উপরের বোতামে ক্লিক করে কুরিয়ার যোগ করুন।"
            />
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-950/50 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-3.5">নাম</th>
                    <th className="py-2 px-3">ডেলিভারি মোড</th>
                    <th className="py-2 px-3">কভারেজ</th>
                    <th className="py-2 px-3">নিষ্পত্তি অ্যাকাউন্ট</th>
                    <th className="py-2 px-3">অবস্থা</th>
                    <th className="py-2 px-3.5 text-right">কাজ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100/80 dark:divide-slate-800/70">
                  {couriers.map((courier) => (
                    <tr
                      key={courier.id}
                      className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/35 ${
                        !courier.active ? 'opacity-60' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3.5 font-semibold text-slate-900 dark:text-white">
                        {courier.name}
                      </td>
                      <td className="py-2.5 px-3">
                        {courier.deliveryType === 'own_delivery' ? (
                          <Badge variant="gold" size="xs">নিজস্ব ডেলিভারি</Badge>
                        ) : (
                          <Badge variant="info" size="xs">বাইরের কুরিয়ার</Badge>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                        {courier.coverageNote || '—'}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-700 dark:text-slate-200">
                        {accountNameById(courier.defaultSettlementAccountId)}
                      </td>
                      <td className="py-2.5 px-3">
                        <Badge variant={courier.active ? 'success' : 'neutral'} size="xs">
                          {courier.active ? 'চালু' : 'বন্ধ'}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => openCourierModal(courier)}
                            leftIcon={<Pencil size={12} />}
                            className="fin-btn-motion"
                          >
                            এডিট
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => void handleToggleCourierActive(courier)}
                            leftIcon={<Power size={12} />}
                            className="fin-btn-motion"
                          >
                            {courier.active ? 'বন্ধ করুন' : 'চালু করুন'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80">
              {couriers.map((courier) => (
                <div
                  key={courier.id}
                  className={`p-3 space-y-2 text-[12px] ${!courier.active ? 'opacity-65' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[13px] font-bold text-slate-900 dark:text-white">
                        {courier.name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {courier.coverageNote || 'কভারেজ উল্লেখ নেই'} ·{' '}
                        {accountNameById(courier.defaultSettlementAccountId)}
                      </div>
                    </div>
                    <Badge variant={courier.active ? 'success' : 'neutral'} size="xs">
                      {courier.active ? 'চালু' : 'বন্ধ'}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    {courier.deliveryType === 'own_delivery' ? (
                      <Badge variant="gold" size="xs">নিজস্ব ডেলিভারি</Badge>
                    ) : (
                      <Badge variant="info" size="xs">বাইরের কুরিয়ার</Badge>
                    )}
                    <div className="inline-flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => openCourierModal(courier)}
                        leftIcon={<Pencil size={12} />}
                      >
                        এডিট
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void handleToggleCourierActive(courier)}
                        leftIcon={<Power size={12} />}
                      >
                        {courier.active ? 'বন্ধ করুন' : 'চালু করুন'}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      {/* Auto-Posting Switch Confirmation Modal */}
      <Modal
        isOpen={Boolean(pendingSwitchKey)}
        onClose={() => !savingSettings && setPendingSwitchKey(null)}
        title={
          pendingNextEnabled
            ? `${pendingMeta?.label || ''} চালু করবেন?`
            : `${pendingMeta?.label || ''} বন্ধ করবেন?`
        }
        size="sm"
      >
        <div className="space-y-3 text-xs">
          <div
            className={`p-3 rounded-xl border flex items-start gap-2 ${
              pendingNextEnabled
                ? 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100'
                : 'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <p className="leading-relaxed">
              {pendingNextEnabled
                ? 'এটি চালু করলে এখন থেকে নতুন লেনদেন Finance-এ পোস্ট হবে।'
                : 'এটি বন্ধ করলে নতুন লেনদেন Finance-এ স্বয়ংক্রিয়ভাবে পোস্ট হবে না।'}
            </p>
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={savingSettings}
              onClick={() => setPendingSwitchKey(null)}
            >
              বাতিল
            </Button>
            <Button
              type="button"
              variant={pendingNextEnabled ? 'primary' : 'danger'}
              size="sm"
              isLoading={savingSettings}
              onClick={() => void handleConfirmToggleAutoPosting()}
            >
              {pendingNextEnabled ? 'হ্যাঁ, চালু করুন' : 'হ্যাঁ, বন্ধ করুন'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add / Edit Courier Modal */}
      <Modal
        isOpen={courierModalOpen}
        onClose={() => !cSaving && setCourierModalOpen(false)}
        title={editingCourier ? `${editingCourier.name} সম্পাদনা` : 'নতুন কুরিয়ার যোগ করুন'}
        subtitle="কুরিয়ার পরিবর্তন বা বন্ধ করলে পুরোনো অর্ডারের ইতিহাস অক্ষত থাকবে।"
        size="sm"
      >
        <form onSubmit={handleSaveCourier} className="space-y-3 text-xs">
          {cError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {cError}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              কুরিয়ারের নাম *
            </label>
            <input
              type="text"
              required
              value={cName}
              onChange={(e) => setCName(e.target.value)}
              placeholder="যেমন: RedX বা Pathao"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              ডেলিভারি মোড
            </label>
            <select
              value={cDeliveryType}
              onChange={(e) => setCDeliveryType(e.target.value as FinCourierDeliveryType)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="external_courier">বাইরের কুরিয়ার (COD ও নিষ্পত্তি)</option>
              <option value="own_delivery">নিজস্ব ডেলিভারি (বাইরের ফি নেই)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              কভারেজ নোট
            </label>
            <input
              type="text"
              value={cCoverage}
              onChange={(e) => setCCoverage(e.target.value)}
              placeholder="যেমন: ঢাকার ভেতরে / সারা বাংলাদেশ"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              নিষ্পত্তি অ্যাকাউন্ট
            </label>
            <select
              value={cSettlementAccId}
              onChange={(e) => setCSettlementAccId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            >
              {eligibleBankMfsAccounts.length > 0 ? (
                eligibleBankMfsAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                    {acc.currentBalance < 0 ? ' (ঋণাত্মক)' : ''}
                  </option>
                ))
              ) : (
                <>
                  <option value="city_bank">City Bank</option>
                  <option value="bkash">bKash</option>
                  <option value="nagad">Nagad</option>
                </>
              )}
            </select>
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setCourierModalOpen(false)}>
              বাতিল
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={cSaving}>
              সংরক্ষণ করুন
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export default FinanceSettingsView;
