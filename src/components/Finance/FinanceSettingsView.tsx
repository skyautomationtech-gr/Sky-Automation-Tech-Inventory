import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Pencil,
  Plus,
  Power,
  ShieldCheck,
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
import { Button, EmptyState, useToast } from '../../design-system';
import { FinResponsiveSheet } from './FinResponsiveSheet';
import { FinanceShell, type FinanceTabId } from './FinanceShell';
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

  // Switch Confirmation Sheet (prevents accidental toggling of Auto-Posting)
  const [pendingSwitchKey, setPendingSwitchKey] = useState<keyof FinAutoPostingFlags | null>(null);

  // Add/Edit Courier Sheet
  const [courierModalOpen, setCourierModalOpen] = useState(false);
  const [editingCourier, setEditingCourier] = useState<FinCourier | null>(null);
  const [cName, setCName] = useState('');
  const [cCoverage, setCCoverage] = useState('');
  const [cDeliveryType, setCDeliveryType] = useState<FinCourierDeliveryType>('external_courier');
  const [cSettlementAccId, setCSettlementAccId] = useState('city_bank');
  const [cSaving, setCSaving] = useState(false);
  const [cError, setCError] = useState<string | null>(null);
  const [togglingCourierId, setTogglingCourierId] = useState<string | null>(null);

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
    if (togglingCourierId) return;
    setTogglingCourierId(courier.id);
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
    } finally {
      setTogglingCourierId(null);
    }
  };

  const eligibleBankMfsAccounts = accounts.filter(
    (a) => a.id !== 'cash_in_hand' && a.active !== false
  );

  const pendingMeta = pendingSwitchKey
    ? AUTO_POSTING_META.find((m) => m.key === pendingSwitchKey)
    : null;
  const pendingNextEnabled = pendingSwitchKey ? !settings.autoPosting[pendingSwitchKey] : false;

  const activeAutoCount = AUTO_POSTING_META.filter((m) => settings.autoPosting[m.key]).length;
  const thresholdDays = settings.courierUnsettledThresholdDays ?? 7;

  return (
    <FinanceShell
      activeTab="fin_settings"
      onNavigate={onNavigate}
      loading={loading}
      onRefresh={() => void loadAll(true)}
    >
      <div className="space-y-4 sm:space-y-5">
        {errorMsg && (
          <div className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-rose-50/90 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800 text-[13px] font-medium text-rose-800 dark:text-rose-300 fin-enter">
            <AlertCircle size={15} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Top Header */}
        <section className="fin-enter flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-[16px] sm:text-[18px] font-bold text-slate-900 dark:text-white tracking-tight">
              কুরিয়ার ও সেটিংস
            </h2>
            <p className="text-[12px] text-slate-600 dark:text-slate-400">
              হিসাবের প্রদর্শন, স্বয়ংক্রিয় পোস্টিং, বিক্রয় স্বীকৃতি ও কুরিয়ার সার্ভিস পরিচালনা করুন।
            </p>
          </div>
        </section>

        {/* Row 1: সংখ্যা প্রদর্শন + স্বয়ংক্রিয় পোস্টিং */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* Card 1: সংখ্যা প্রদর্শন */}
          <section className="fin-glass-card rounded-3xl p-4 sm:p-5 space-y-4 flex flex-col justify-between fin-enter">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#D4AF37]/15 border border-[#D4AF37]/35 flex items-center justify-center text-[#93741E] dark:text-[#E2C255] shrink-0">
                <Sliders size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                  সংখ্যা প্রদর্শন
                </h3>
                <p className="text-[12px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                  Finance-এর সব টাকার অঙ্ক কোন অক্ষরে দেখাবে বেছে নিন; ইনপুটে দুই লিপিই কাজ করবে।
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleNumberFormatChange('bn')}
                className={`fin-btn-motion min-h-[88px] p-3.5 rounded-2xl border text-left cursor-pointer flex flex-col justify-between gap-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                  numFmt === 'bn'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/12 dark:bg-[#D4AF37]/18 ring-1 ring-[#D4AF37]/45'
                    : 'border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-950/45 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                    বাংলা ডিজিট
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      numFmt === 'bn'
                        ? 'bg-[#D4AF37]/20 text-[#7A5E14] dark:text-[#E2C255]'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                    }`}
                  >
                    {numFmt === 'bn' ? 'সক্রিয়' : 'নির্বাচন'}
                  </span>
                </div>
                <div className="text-[20px] font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                  {formatBDTAmount(1234.5, 'bn')}
                </div>
              </button>

              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleNumberFormatChange('en')}
                className={`fin-btn-motion min-h-[88px] p-3.5 rounded-2xl border text-left cursor-pointer flex flex-col justify-between gap-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                  numFmt === 'en'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/12 dark:bg-[#D4AF37]/18 ring-1 ring-[#D4AF37]/45'
                    : 'border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-950/45 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                    ইংরেজি ডিজিট
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      numFmt === 'en'
                        ? 'bg-[#D4AF37]/20 text-[#7A5E14] dark:text-[#E2C255]'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                    }`}
                  >
                    {numFmt === 'en' ? 'সক্রিয়' : 'নির্বাচন'}
                  </span>
                </div>
                <div className="text-[20px] font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                  {formatBDTAmount(1234.5, 'en')}
                </div>
              </button>
            </div>
          </section>

          {/* Card 2: স্বয়ংক্রিয় পোস্টিং */}
          <section className="fin-glass-card rounded-3xl p-4 sm:p-5 space-y-3.5 fin-enter fin-enter-d1">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-amber-500/12 border border-amber-500/30 flex items-center justify-center text-amber-700 dark:text-amber-300 shrink-0">
                  <Power size={18} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                    স্বয়ংক্রিয় পোস্টিং
                  </h3>
                  <p className="text-[12px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                    বন্ধ থাকলে নতুন অর্ডার বা অগ্রিম থেকে লেডজারে স্বয়ংক্রিয় এন্ট্রি যুক্ত হবে না।
                  </p>
                </div>
              </div>
              <span
                className={`shrink-0 inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums border ${
                  activeAutoCount === 0
                    ? 'bg-rose-500/10 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300 border-rose-300/60 dark:border-rose-800/70'
                    : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-300/60 dark:border-emerald-800/70'
                }`}
              >
                {activeAutoCount === 0
                  ? 'সব বন্ধ'
                  : `${formatCountDisplay(activeAutoCount, numFmt)}টি চালু`}
              </span>
            </div>

            <div className="space-y-2">
              {AUTO_POSTING_META.map((item) => {
                const enabled = settings.autoPosting[item.key];
                return (
                  <div
                    key={item.key}
                    className="rounded-2xl border border-slate-200/75 dark:border-slate-800/80 bg-white/65 dark:bg-slate-950/45 px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
                        {item.label}
                      </div>
                      <p className="text-[11.5px] text-slate-600 dark:text-slate-400 leading-snug mt-0.5">
                        {item.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                          enabled
                            ? 'bg-emerald-500/12 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-300/70 dark:border-emerald-700/70'
                            : 'bg-rose-500/10 text-rose-700 dark:bg-rose-950/45 dark:text-rose-300 border-rose-300/60 dark:border-rose-800/65'
                        }`}
                      >
                        {enabled ? 'চালু' : 'বন্ধ'}
                      </span>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={`${item.label} ${enabled ? 'চালু আছে' : 'বন্ধ আছে'}`}
                        disabled={savingSettings || loading}
                        onClick={() => setPendingSwitchKey(item.key)}
                        className="fin-btn-motion min-h-[40px] inline-flex items-center justify-center px-1 rounded-full cursor-pointer disabled:opacity-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                      >
                        <span
                          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-200 ${
                            enabled
                              ? 'bg-emerald-600 border-emerald-500'
                              : 'bg-slate-300/90 dark:bg-slate-700 border-slate-400/60 dark:border-slate-600'
                          }`}
                        >
                          <span
                            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                              enabled ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        {/* Row 2: বিক্রয় স্বীকৃতি ও নগদ জমা + কুরিয়ার বিলম্ব সতর্কতা */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* Card 3: বিক্রয় স্বীকৃতি ও নগদ জমা */}
          <section className="fin-glass-card rounded-3xl p-4 sm:p-5 space-y-4 fin-enter fin-enter-d2">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/12 border border-emerald-500/30 flex items-center justify-center text-emerald-700 dark:text-emerald-300 shrink-0">
                <Wallet size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                  বিক্রয় স্বীকৃতি ও নগদ জমা
                </h3>
                <p className="text-[12px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                  অর্ডারের বিক্রয় কখন হিসাবভুক্ত হবে এবং নগদ পেমেন্ট কোন অ্যাকাউন্টে জমা হবে তা ঠিক করুন।
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaleRecognitionChange('confirmation')}
                className={`fin-btn-motion min-h-[82px] p-3.5 rounded-2xl border text-left cursor-pointer flex flex-col justify-between gap-1.5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                  (settings.saleRecognitionPoint || 'confirmation') === 'confirmation'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/12 dark:bg-[#D4AF37]/18 ring-1 ring-[#D4AF37]/45'
                    : 'border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-950/45 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                    অর্ডার নিশ্চিত হলে
                  </span>
                  {(settings.saleRecognitionPoint || 'confirmation') === 'confirmation' && (
                    <CheckCircle2 size={15} className="text-[#93741E] dark:text-[#E2C255] shrink-0" />
                  )}
                </div>
                <p className="text-[11.5px] text-slate-600 dark:text-slate-400 leading-snug">
                  অর্ডার নিশ্চিত হওয়ার সাথে সাথে বিক্রি ও খরচ পোস্ট হবে।
                </p>
              </button>

              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaleRecognitionChange('delivered')}
                className={`fin-btn-motion min-h-[82px] p-3.5 rounded-2xl border text-left cursor-pointer flex flex-col justify-between gap-1.5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                  settings.saleRecognitionPoint === 'delivered'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/12 dark:bg-[#D4AF37]/18 ring-1 ring-[#D4AF37]/45'
                    : 'border-slate-200/80 dark:border-slate-800 bg-white/70 dark:bg-slate-950/45 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                    ডেলিভারি হলে
                  </span>
                  {settings.saleRecognitionPoint === 'delivered' && (
                    <CheckCircle2 size={15} className="text-[#93741E] dark:text-[#E2C255] shrink-0" />
                  )}
                </div>
                <p className="text-[11.5px] text-slate-600 dark:text-slate-400 leading-snug">
                  ডেলিভারি সম্পন্ন না হওয়া পর্যন্ত প্রাপ্ত টাকা অগ্রিম হিসেবে থাকবে।
                </p>
              </button>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/65 dark:bg-slate-950/45 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <label
                  htmlFor="fin-default-cash-account"
                  className="block text-[13px] font-semibold text-slate-900 dark:text-white"
                >
                  নগদ পেমেন্ট জমার অ্যাকাউন্ট
                </label>
                <p className="text-[11.5px] text-slate-600 dark:text-slate-400 mt-0.5">
                  নগদ হিসেবে পাওয়া টাকা সরাসরি এই অ্যাকাউন্টে যোগ হবে।
                </p>
              </div>
              <select
                id="fin-default-cash-account"
                value={
                  settings.defaultCashAccountId && settings.defaultCashAccountId !== 'cash_in_hand'
                    ? settings.defaultCashAccountId
                    : 'city_bank'
                }
                disabled={savingSettings}
                onChange={(e) => void handleDefaultCashAccountChange(e.target.value)}
                aria-label="নগদ পেমেন্ট কোন অ্যাকাউন্টে জমা"
                className="min-h-[40px] rounded-xl border border-slate-300/90 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-[12.5px] font-semibold text-slate-900 dark:text-slate-100 cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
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
          </section>

          {/* Card 4: কুরিয়ার বিলম্ব সতর্কতা */}
          <section className="fin-glass-card rounded-3xl p-4 sm:p-5 space-y-4 flex flex-col justify-between fin-enter fin-enter-d2">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-rose-500/12 border border-rose-500/30 flex items-center justify-center text-rose-700 dark:text-rose-300 shrink-0">
                  <Clock size={18} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                    কুরিয়ার বিলম্ব সতর্কতা
                  </h3>
                  <p className="text-[12px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                    ডেলিভারির কত দিন পেরিয়ে গেলে কুরিয়ারের বকেয়ায় লাল সতর্কতা দেখাবে তা নির্ধারণ করুন।
                  </p>
                </div>
              </div>

              <span className="shrink-0 inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums bg-[#D4AF37]/15 text-[#7A5E14] dark:text-[#E2C255] border border-[#D4AF37]/30">
                {formatDigits(String(thresholdDays), numFmt)} দিন
              </span>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[3, 5, 7, 14].map((d) => {
                  const active = thresholdDays === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      disabled={savingSettings}
                      onClick={() => void handleThresholdDaysChange(d)}
                      aria-pressed={active}
                      className={`fin-btn-motion min-h-[48px] px-3 py-2.5 rounded-2xl text-[13px] font-bold cursor-pointer tabular-nums border flex flex-col items-center justify-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                        active
                          ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 border-slate-900 dark:border-[#D4AF37] shadow-xs'
                          : 'bg-white/75 dark:bg-slate-950/50 border-slate-200/80 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <span>{formatDigits(String(d), numFmt)} দিন</span>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-2xl border border-slate-200/75 dark:border-slate-800 bg-white/60 dark:bg-slate-950/40 px-3.5 py-2.5 flex items-center gap-2 text-[12px] text-slate-600 dark:text-slate-300">
                <ShieldCheck size={15} className="text-[#93741E] dark:text-[#E2C255] shrink-0" />
                <span>
                  কুরিয়ার সেটেলমেন্ট বোর্ডে {formatDigits(String(thresholdDays), numFmt)} দিনের বেশি বকেয়া অর্ডার স্বয়ংক্রিয়ভাবে লাল ব্যাজে হাইলাইট হবে।
                </span>
              </div>
            </div>
          </section>
        </div>

        {/* Row 3: কুরিয়ার তালিকা — Mesh-Glass Card Grid */}
        <section className="fin-glass-card rounded-3xl p-4 sm:p-5 space-y-4 fin-enter fin-enter-d3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-sky-500/12 border border-sky-500/30 flex items-center justify-center text-sky-700 dark:text-sky-300 shrink-0">
                <Truck size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                  কুরিয়ার তালিকা ({formatCountDisplay(couriers.length, numFmt)})
                </h3>
                <p className="text-[12px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                  নিজস্ব ডেলিভারি ও বাইরের কুরিয়ারের মোড, এলাকা ও নিষ্পত্তি অ্যাকাউন্ট কার্ড আকারে পরিচালনা করুন।
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => openCourierModal(null)}
              className="fin-btn-motion min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl text-[12.5px] font-semibold bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 shadow-xs cursor-pointer whitespace-nowrap focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
            >
              <Plus size={15} />
              <span>কুরিয়ার যোগ</span>
            </button>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {Array.from({ length: 3 }).map((_, idx) => (
                <div key={idx} className="h-40 rounded-2xl fin-skeleton" />
              ))}
            </div>
          ) : couriers.length === 0 ? (
            <div className="py-6">
              <EmptyState
                icon={<Truck size={26} className="text-slate-400" />}
                title="এখনো কোনো কুরিয়ার যোগ করা হয়নি"
                description="উপরের 'কুরিয়ার যোগ' বোতামে ক্লিক করে নতুন কুরিয়ার যুক্ত করুন।"
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {couriers.map((courier) => {
                const isOwn = courier.deliveryType === 'own_delivery';
                const busy = togglingCourierId === courier.id;
                return (
                  <article
                    key={courier.id}
                    className={`fin-glass-card fin-card-hover rounded-2xl p-4 flex flex-col justify-between gap-3.5 ${
                      !courier.active ? 'opacity-70' : ''
                    }`}
                  >
                    {/* Card Header: Name + Mode Pill + Status Switch */}
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0 space-y-1.5">
                        <h4 className="text-[15px] font-bold text-slate-900 dark:text-white truncate">
                          {courier.name}
                        </h4>
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                            isOwn
                              ? 'bg-[#D4AF37]/15 text-[#7A5E14] dark:text-[#E2C255] border-[#D4AF37]/35'
                              : 'bg-sky-500/12 text-sky-800 dark:text-sky-300 border-sky-300/60 dark:border-sky-700/60'
                          }`}
                        >
                          {isOwn ? 'নিজস্ব ডেলিভারি' : 'বাইরের কুরিয়ার'}
                        </span>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={courier.active}
                        aria-label={`${courier.name} ${courier.active ? 'চালু আছে' : 'বন্ধ আছে'}`}
                        disabled={busy}
                        onClick={() => void handleToggleCourierActive(courier)}
                        className="fin-btn-motion min-h-[40px] inline-flex items-center gap-2 pl-2 pr-1 rounded-full cursor-pointer disabled:opacity-50 shrink-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                      >
                        <span
                          className={`text-[11px] font-bold ${
                            courier.active
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {courier.active ? 'চালু' : 'বন্ধ'}
                        </span>
                        <span
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 ${
                            courier.active
                              ? 'bg-emerald-600 border-emerald-500'
                              : 'bg-slate-300/90 dark:bg-slate-700 border-slate-400/60 dark:border-slate-600'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                              courier.active ? 'translate-x-5.5' : 'translate-x-1'
                            }`}
                          />
                        </span>
                      </button>
                    </div>

                    {/* Metadata Box: কভারেজ & নিষ্পত্তি অ্যাকাউন্ট */}
                    <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200/75 dark:border-slate-800/80 bg-white/60 dark:bg-slate-950/40 px-3 py-2.5 text-[12px]">
                      <div className="min-w-0">
                        <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          কভারেজ
                        </span>
                        <span className="mt-0.5 block font-medium text-slate-800 dark:text-slate-200 truncate">
                          {courier.coverageNote || 'উল্লেখ নেই'}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                          নিষ্পত্তি অ্যাকাউন্ট
                        </span>
                        <span className="mt-0.5 block font-semibold text-slate-900 dark:text-white truncate">
                          {accountNameById(courier.defaultSettlementAccountId)}
                        </span>
                      </div>
                    </div>

                    {/* Card Footer Action */}
                    <div className="flex items-center justify-end pt-0.5">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => openCourierModal(courier)}
                        leftIcon={<Pencil size={13} />}
                        className="fin-btn-motion min-h-[40px] w-full sm:w-auto rounded-xl"
                      >
                        এডিট
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Auto-Posting Switch Confirmation Sheet */}
      <FinResponsiveSheet
        isOpen={Boolean(pendingSwitchKey)}
        onClose={() => !savingSettings && setPendingSwitchKey(null)}
        title={
          pendingNextEnabled
            ? `${pendingMeta?.label || ''} চালু করবেন?`
            : `${pendingMeta?.label || ''} বন্ধ করবেন?`
        }
        subtitle="স্বয়ংক্রিয় লেডজার পোস্টিং পরিবর্তনের আগে নিশ্চিত করুন"
        disableClose={savingSettings}
      >
        <div className="space-y-4 text-[13px]">
          <div
            className={`p-3.5 rounded-2xl border flex items-start gap-2.5 ${
              pendingNextEnabled
                ? 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100'
                : 'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <p className="leading-relaxed">
              {pendingNextEnabled
                ? 'এটি চালু করলে এখন থেকে নতুন লেনদেন Finance লেডজারে স্বয়ংক্রিয়ভাবে পোস্ট হবে।'
                : 'এটি বন্ধ করলে নতুন লেনদেন Finance লেডজারে স্বয়ংক্রিয়ভাবে পোস্ট হবে না।'}
            </p>
          </div>

          <div className="pt-3 flex items-center justify-end gap-2.5 border-t border-slate-200/75 dark:border-slate-800">
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={savingSettings}
              onClick={() => setPendingSwitchKey(null)}
              className="min-h-[40px]"
            >
              বাতিল
            </Button>
            <Button
              type="button"
              variant={pendingNextEnabled ? 'primary' : 'danger'}
              size="md"
              isLoading={savingSettings}
              onClick={() => void handleConfirmToggleAutoPosting()}
              className="min-h-[40px]"
            >
              {pendingNextEnabled ? 'হ্যাঁ, চালু করুন' : 'হ্যাঁ, বন্ধ করুন'}
            </Button>
          </div>
        </div>
      </FinResponsiveSheet>

      {/* Add / Edit Courier Sheet */}
      <FinResponsiveSheet
        isOpen={courierModalOpen}
        onClose={() => !cSaving && setCourierModalOpen(false)}
        title={editingCourier ? `${editingCourier.name} সম্পাদনা` : 'নতুন কুরিয়ার যোগ করুন'}
        subtitle="কুরিয়ার পরিবর্তন বা বন্ধ করলে পুরোনো অর্ডারের ইতিহাস অক্ষত থাকবে।"
        disableClose={cSaving}
      >
        <form onSubmit={handleSaveCourier} className="space-y-4 text-[13px]">
          {cError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800 text-[12.5px] font-semibold text-rose-800 dark:text-rose-300">
              {cError}
            </div>
          )}

          <div>
            <label className="block text-[12px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              কুরিয়ারের নাম *
            </label>
            <input
              type="text"
              required
              value={cName}
              onChange={(e) => setCName(e.target.value)}
              placeholder="যেমন: RedX বা Pathao"
              className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              ডেলিভারি মোড
            </label>
            <select
              value={cDeliveryType}
              onChange={(e) => setCDeliveryType(e.target.value as FinCourierDeliveryType)}
              className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-[13px] text-slate-900 dark:text-slate-100"
            >
              <option value="external_courier">বাইরের কুরিয়ার (COD ও নিষ্পত্তি)</option>
              <option value="own_delivery">নিজস্ব ডেলিভারি (বাইরের ফি নেই)</option>
            </select>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              কভারেজ নোট
            </label>
            <input
              type="text"
              value={cCoverage}
              onChange={(e) => setCCoverage(e.target.value)}
              placeholder="যেমন: ঢাকার ভেতরে / সারা বাংলাদেশ"
              className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              নিষ্পত্তি অ্যাকাউন্ট
            </label>
            <select
              value={cSettlementAccId}
              onChange={(e) => setCSettlementAccId(e.target.value)}
              className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-[13px] text-slate-900 dark:text-slate-100"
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

          <div className="pt-3 flex items-center justify-end gap-2.5 border-t border-slate-200/75 dark:border-slate-800">
            <Button
              type="button"
              variant="ghost"
              size="md"
              onClick={() => setCourierModalOpen(false)}
              className="min-h-[40px]"
            >
              বাতিল
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              isLoading={cSaving}
              className="min-h-[40px]"
            >
              সংরক্ষণ করুন
            </Button>
          </div>
        </form>
      </FinResponsiveSheet>
    </FinanceShell>
  );
};

export default FinanceSettingsView;
