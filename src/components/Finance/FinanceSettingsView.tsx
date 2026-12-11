import React, { useCallback, useEffect, useState } from 'react';
import {
  Truck,
  Plus,
  Pencil,
  Power,
  AlertCircle,
  CheckCircle2,
  Sliders,
  ShieldAlert,
  RotateCcw,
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
import { formatBDTAmount } from '../../finance/format';
import {
  FINANCE_MAX_READS_PER_MIN,
  getScreenReadsLastMinute,
  resetFinanceQuotaCap,
} from '../../firebase/meteredFirestore';
import { Badge, Button, Card, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';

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
    label: 'Sales Payments Auto-Posting',
    description: 'Post verified order revenue, COGS, collections, courier receivable & due settlements atomically to fin_ledger.',
  },
  {
    key: 'advances',
    label: 'Pre-Order Advances Auto-Posting',
    description: 'Post new & verified Pre-Order customer deposits/refunds into Customer Advances liability (2100).',
  },
  {
    key: 'courierSettlement',
    label: 'Courier Settlement Auto-Posting',
    description: 'Apply external courier COD remit, held delivery charges (2150), and shortfall payable (2300) rules.',
  },
  {
    key: 'supplierPayments',
    label: 'Supplier Payments Auto-Posting',
    description: 'Post Pre-Order China supplier payments into Inventory in Transit (1250) from the paying account.',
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
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [readsPerMin, setReadsPerMin] = useState(() => getScreenReadsLastMinute('Finance'));

  useEffect(() => {
    const id = window.setInterval(() => {
      setReadsPerMin(getScreenReadsLastMinute('Finance'));
    }, 1500);
    return () => window.clearInterval(id);
  }, []);

  // Add/Edit Courier Modal
  const [courierModalOpen, setCourierModalOpen] = useState(false);
  const [editingCourier, setEditingCourier] = useState<FinCourier | null>(null);
  const [cName, setCName] = useState('');
  const [cCoverage, setCCoverage] = useState('');
  const [cDeliveryType, setCDeliveryType] = useState<FinCourierDeliveryType>('external_courier');
  const [cSettlementAccId, setCSettlementAccId] = useState('city_bank');
  const [cSaving, setCSaving] = useState(false);
  const [cError, setCError] = useState<string | null>(null);

  const loadAll = useCallback(async (forceRefresh = false) => {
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
      const msg = err?.message || 'Failed to load Finance settings.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 4000);
    return () => clearTimeout(t);
  }, [toastMsg]);

  const handleNumberFormatChange = async (nextFormat: FinNumberDisplayFormat) => {
    if (nextFormat === settings.numberFormat || savingSettings) return;
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const saved = await saveFinSettings({ numberFormat: nextFormat }, user);
      setSettings(saved);
      const msg =
        nextFormat === 'bn'
          ? 'Number display switched to Bangla digits (e.g. ৳১,২৩৪.৫০).'
          : 'Number display switched to English digits (e.g. ৳1,234.50).';
      setToastMsg(msg);
      showToast(msg, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to save number format.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleAutoPosting = async (key: keyof FinAutoPostingFlags) => {
    if (savingSettings) return;
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const nextVal = !settings.autoPosting[key];
      const saved = await saveFinSettings(
        { autoPosting: { [key]: nextVal } },
        user
      );
      setSettings(saved);
      const msg = `${key} set to ${nextVal ? 'ON' : 'OFF'}.`;
      setToastMsg(msg);
      showToast(msg, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to update auto-posting switch.';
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
      const msg =
        nextPoint === 'confirmation'
          ? 'Sales & COGS now recognize on Order Confirmation.'
          : 'Sales & COGS now recognize on Delivery.';
      setToastMsg(msg);
      showToast(msg, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to save sale recognition point.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleLegacySync = async () => {
    if (savingSettings) return;
    setSavingSettings(true);
    setErrorMsg(null);
    try {
      const currentVal = settings.legacyAccountingPostingsEnabled === true;
      const nextVal = !currentVal;
      const saved = await saveFinSettings({ legacyAccountingPostingsEnabled: nextVal }, user);
      setSettings(saved);
      const msg = `Legacy accountingPostings sync turned ${nextVal ? 'ON' : 'OFF'}.`;
      setToastMsg(msg);
      showToast(msg, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to update legacy sync toggle.';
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
      const msg = `Courier unsettled alert threshold set to ${clamped} days.`;
      setToastMsg(msg);
      showToast(msg, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to save courier alert threshold.';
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
      const name = accountNameById(nextAccId);
      const msg = `Cash payments now route directly to ${name}.`;
      setToastMsg(msg);
      showToast(msg, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to save default cash account.';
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
      setCError('Courier name is required.');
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
      const msg = `${editingCourier ? 'Updated' : 'Added'} courier "${cName.trim()}".`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadAll(true);
    } catch (err: any) {
      const msg = err?.message || 'Failed to save courier.';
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
      const msg = `${courier.name} ${courier.active ? 'deactivated' : 'activated'}.`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadAll(true);
    } catch (err: any) {
      const msg = err?.message || 'Could not update courier status.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const eligibleBankMfsAccounts = accounts.filter(
    (a) => a.id !== 'cash_in_hand' && a.active !== false
  );

  const accountNameById = (id: string) =>
    accounts.find((a) => a.id === id)?.name ||
    (id === 'city_bank' ? 'City Bank' : id === 'cash_in_hand' ? 'Cash in Hand (Disabled)' : id);

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_settings"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadAll(true)}
        numberFormat={settings.numberFormat}
      />

      {toastMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 size={14} className="shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Number Display Format */}
        <Card
          header={
            <div className="flex items-center gap-2">
              <Sliders size={15} className="text-[#D4AF37]" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                Number Display &amp; Input Preference
              </h2>
            </div>
          }
          padding="md"
        >
          <div className="space-y-3">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Choose how amounts are displayed across Finance. All Finance number inputs accept both Bangla (<span className="font-mono">০–৯</span>) and English (<span className="font-mono">0–9</span>) digits regardless of display mode.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleNumberFormatChange('bn')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  settings.numberFormat === 'bn'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    Bangla Digits (Default)
                  </span>
                  {settings.numberFormat === 'bn' && <Badge variant="gold" size="xs">Active</Badge>}
                </div>
                <div className="mt-1.5 text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatBDTAmount(1234.5, 'bn')}
                </div>
              </button>

              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleNumberFormatChange('en')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  settings.numberFormat === 'en'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    English Digits
                  </span>
                  {settings.numberFormat === 'en' && <Badge variant="gold" size="xs">Active</Badge>}
                </div>
                <div className="mt-1.5 text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatBDTAmount(1234.5, 'en')}
                </div>
              </button>
            </div>
          </div>
        </Card>

        {/* Auto-Posting Controls */}
        <Card
          header={
            <div className="flex items-center justify-between w-full">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                Auto-Posting Controls (Prompts 2–4)
              </h2>
              <Badge variant="neutral" size="xs">4 Switches</Badge>
            </div>
          }
          padding="sm"
        >
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {AUTO_POSTING_META.map((item) => {
              const enabled = settings.autoPosting[item.key];
              return (
                <div key={item.key} className="py-2.5 px-1 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      {item.label}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                      {item.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() => void handleToggleAutoPosting(item.key)}
                    className={`px-3 py-1 rounded-lg text-[11px] font-bold shrink-0 transition-colors cursor-pointer ${
                      enabled
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      {/* Sale Recognition Timing & Legacy Sync */}
      <Card
        header={
          <div className="flex items-center justify-between w-full">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
              Sale Recognition Timing &amp; Legacy Sync
            </h2>
            <Badge variant="gold" size="xs">
              {(settings.saleRecognitionPoint || 'confirmation') === 'confirmation'
                ? 'On Confirmation'
                : 'On Delivered'}
            </Badge>
          </div>
        }
        padding="md"
      >
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <div className="space-y-2.5">
            <div className="text-xs font-bold text-slate-900 dark:text-white">
              Recognize Revenue &amp; COGS on:
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Determines when confirmed sales orders post Revenue (4000) and Cost of Goods Sold (5000). Prepayments always book into Customer Advances (2100) until recognition.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaleRecognitionChange('confirmation')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  (settings.saleRecognitionPoint || 'confirmation') === 'confirmation'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    Confirmation (Default)
                  </span>
                  {(settings.saleRecognitionPoint || 'confirmation') === 'confirmation' && (
                    <Badge variant="gold" size="xs">Active</Badge>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Posts sale + COGS immediately when order is Confirmed (or placed Confirmed / Pre-Order converted).
                </p>
              </button>

              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaleRecognitionChange('delivered')}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  settings.saleRecognitionPoint === 'delivered'
                    ? 'border-[#D4AF37] bg-[#D4AF37]/10 dark:bg-[#D4AF37]/15 ring-1 ring-[#D4AF37]/40'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    Delivered
                  </span>
                  {settings.saleRecognitionPoint === 'delivered' && (
                    <Badge variant="gold" size="xs">Active</Badge>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Holds receipts in Customer Advances (2100) until order status reaches Delivered.
                </p>
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Legacy Dual-Write (`accountingPostings`)
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                  Keep OFF so Pre-Order and Order events write solely to the new <span className="font-mono">fin_ledger</span> without writing legacy <span className="font-mono">accountingPostings</span> docs.
                </p>
              </div>
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleToggleLegacySync()}
                className={`px-3 py-1 rounded-lg text-[11px] font-bold shrink-0 transition-colors cursor-pointer ${
                  settings.legacyAccountingPostingsEnabled === true
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                    : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700'
                }`}
              >
                {settings.legacyAccountingPostingsEnabled === true ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 max-w-sm">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Cash Payments Deposit Into
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  We do not keep a physical Cash in Hand drawer. Any order or due recorded as &ldquo;Cash&rdquo; routes directly here (default City Bank).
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
                aria-label="Cash Payments Deposit Into"
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100"
              >
                {eligibleBankMfsAccounts.length > 0 ? (
                  eligibleBankMfsAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                      {acc.currentBalance < 0 ? ' (Negative)' : ''}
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

            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Courier Unsettled Age Alert Threshold
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Highlight delivered COD orders awaiting settlement older than this many days (default 7).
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
                      className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {d}d
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* Couriers Registry */}
      <Card
        header={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <Truck size={16} className="text-[#D4AF37]" />
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  Courier Partners &amp; Own Delivery ({couriers.length})
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Sky Express marks own-delivery orders (৳0 external fee; COD collected directly). External couriers track COD remit vs Courier Receivable.
                </p>
              </div>
            </div>
            <Button
              variant="primary"
              size="xs"
              onClick={() => openCourierModal(null)}
              leftIcon={<Plus size={13} />}
            >
              Add Courier
            </Button>
          </div>
        }
        padding="none"
      >
        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading couriers...</div>
        ) : couriers.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Truck size={24} />}
              title="No Couriers Seeded Yet"
              description="Confirm Opening Balances to automatically seed Carrybee, Steadfast, Paperfly, and Sky Express, or add one manually."
              action={
                <Button variant="primary" size="sm" onClick={() => onNavigate('fin_opening')}>
                  Open Opening Wizard
                </Button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  <th className="py-2.5 px-4">Courier Name</th>
                  <th className="py-2.5 px-3">Delivery Mode</th>
                  <th className="py-2.5 px-3">Coverage Note</th>
                  <th className="py-2.5 px-3">Default Settlement Account</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                {couriers.map((courier) => (
                  <tr key={courier.id} className={!courier.active ? 'opacity-60' : ''}>
                    <td className="py-2.5 px-4 font-bold text-slate-900 dark:text-white">
                      {courier.name}
                    </td>
                    <td className="py-2.5 px-3">
                      {courier.deliveryType === 'own_delivery' ? (
                        <Badge variant="gold" size="xs">Own Delivery · ৳0 Courier Fee</Badge>
                      ) : (
                        <Badge variant="info" size="xs">External Courier</Badge>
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
                        {courier.active ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => openCourierModal(courier)}
                          leftIcon={<Pencil size={12} />}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => void handleToggleCourierActive(courier)}
                          leftIcon={<Power size={12} />}
                        >
                          {courier.active ? 'Disable' : 'Enable'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Finance Read Cap (500/min Protection) */}
      <Card
        header={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <ShieldAlert size={15} className="text-[#D4AF37]" />
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  Finance Per-Minute Read Cap
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Manual scanners (Balance Integrity, Summary Rebuild, Backfill) only run when explicitly clicked and confirmed.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={readsPerMin >= FINANCE_MAX_READS_PER_MIN ? 'danger' : 'neutral'} size="xs">
                Finance Reads: {readsPerMin}/{FINANCE_MAX_READS_PER_MIN} per min
              </Badge>
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  resetFinanceQuotaCap();
                  setReadsPerMin(getScreenReadsLastMinute('Finance'));
                  showToast('Finance per-minute read cap counter reset.', 'success');
                }}
                leftIcon={<RotateCcw size={11} />}
              >
                Reset Counter
              </Button>
            </div>
          </div>
        }
        padding="md"
      >
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Zero background listeners run in Finance. Automatic daily read protection caps Finance to {FINANCE_MAX_READS_PER_MIN} reads/minute so runaway scans cannot exhaust quota.
        </p>
      </Card>

      {/* Add / Edit Courier Modal */}
      <Modal
        isOpen={courierModalOpen}
        onClose={() => !cSaving && setCourierModalOpen(false)}
        title={editingCourier ? `Edit ${editingCourier.name}` : 'Add Courier Partner'}
        subtitle="Couriers can be updated or deactivated anytime without breaking order history."
        size="sm"
      >
        <form onSubmit={handleSaveCourier} className="space-y-3">
          {cError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {cError}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Courier Name *
            </label>
            <input
              type="text"
              required
              value={cName}
              onChange={(e) => setCName(e.target.value)}
              placeholder="e.g. RedX or Pathao"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Delivery Type
            </label>
            <select
              value={cDeliveryType}
              onChange={(e) => setCDeliveryType(e.target.value as FinCourierDeliveryType)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="external_courier">External Courier (COD &amp; Remit Settlement)</option>
              <option value="own_delivery">Own Delivery (No External Courier Fee)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Coverage Note
            </label>
            <input
              type="text"
              value={cCoverage}
              onChange={(e) => setCCoverage(e.target.value)}
              placeholder="e.g. inside Dhaka / all Bangladesh"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Default Settlement Account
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
                    {acc.currentBalance < 0 ? ' (Negative)' : ''}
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
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={cSaving}>
              Save Courier
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export default FinanceSettingsView;
