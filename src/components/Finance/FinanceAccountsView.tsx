import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Landmark,
  Wallet,
  Smartphone,
  ArrowLeftRight,
  ArrowUpRight,
  Plus,
  Pencil,
  Power,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import type {
  FinAccount,
  FinAccountRole,
  FinAccountType,
  FinGlobalSummaryDoc,
  FinSettings,
  UserProfile,
} from '../../types';
import {
  createFinAccount,
  getDefaultFinSettings,
  getFinAccounts,
  getFinSettings,
  getFinSummaryGlobal,
  postSweepToCityBankTransaction,
  postTransferTransaction,
  updateFinAccount,
} from '../../finance/finDb';
import { formatBDTAmount, roundMoney2 } from '../../finance/format';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { Button, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';
import { NumberInput } from './NumberInput';
import {
  AnimatedMoney,
  FIN_ACCOUNT_ROLE_BN,
  FIN_ACCOUNT_TYPE_BN,
  formatCountDisplay,
} from './finUiKit';

interface FinanceAccountsViewProps {
  user: UserProfile;
  onNavigate: (tab: FinanceTabId) => void;
}

export const FinanceAccountsView: React.FC<FinanceAccountsViewProps> = ({
  user,
  onNavigate,
}) => {
  const { showToast } = useToast();
  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [summaryGlobal, setSummaryGlobal] = useState<FinGlobalSummaryDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [showInactive, setShowInactive] = useState(false);

  // Sweep to City Bank Modal state
  const [sweepTarget, setSweepTarget] = useState<FinAccount | null>(null);
  const [sweepAmount, setSweepAmount] = useState<number | null>(0);
  const [sweepFee, setSweepFee] = useState<number | null>(0);
  const [sweepDate, setSweepDate] = useState(() => getDhakaIsoDate());
  const [sweepNote, setSweepNote] = useState('');
  const [sweepAllowOverdraft, setSweepAllowOverdraft] = useState(false);
  const [sweepOverdraftReason, setSweepOverdraftReason] = useState('');
  const [sweepSubmitting, setSweepSubmitting] = useState(false);
  const [sweepError, setSweepError] = useState<string | null>(null);

  // Transfer Modal state
  const [transferOpen, setTransferOpen] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('city_bank');
  const [transferAmount, setTransferAmount] = useState<number | null>(0);
  const [transferDate, setTransferDate] = useState(() => getDhakaIsoDate());
  const [transferNote, setTransferNote] = useState('');
  const [transferAllowOverdraft, setTransferAllowOverdraft] = useState(false);
  const [transferOverdraftReason, setTransferOverdraftReason] = useState('');
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);

  // Add Account Modal state
  const [addOpen, setAddOpen] = useState(false);
  const [newAccName, setNewAccName] = useState('');
  const [newAccType, setNewAccType] = useState<FinAccountType>('mfs');
  const [newAccRole, setNewAccRole] = useState<FinAccountRole>('collection_wallet');
  const [newAccOpeningBal, setNewAccOpeningBal] = useState<number | null>(0);
  const [newAccNote, setNewAccNote] = useState('');
  const [addSubmitting, setAddSubmitting] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Edit / Rename Account Modal state
  const [editTarget, setEditTarget] = useState<FinAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const loadData = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [loadedSettings, loadedAccounts, loadedSummaryGlobal] = await Promise.all([
          getFinSettings({ forceRefresh }),
          getFinAccounts({ forceRefresh }),
          getFinSummaryGlobal({ forceRefresh }),
        ]);
        setSettings(loadedSettings);
        setAccounts(loadedAccounts);
        setSummaryGlobal(loadedSummaryGlobal);
      } catch (err: any) {
        const msg = err?.message || 'অ্যাকাউন্ট তালিকা লোড করা যায়নি।';
        setErrorMsg(msg);
        showToast(msg, 'error');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    if (!toastMsg) return;
    const timer = setTimeout(() => setToastMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [toastMsg]);

  const fmt = useCallback(
    (amt: number) => formatBDTAmount(amt, settings.numberFormat),
    [settings.numberFormat]
  );

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.active && a.id !== 'cash_in_hand'),
    [accounts]
  );

  const visibleAccounts = useMemo(
    () =>
      accounts.filter((a) => {
        if (a.id === 'cash_in_hand' && roundMoney2(a.currentBalance) === 0) return false;
        return showInactive ? true : a.active;
      }),
    [accounts, showInactive]
  );

  const cityBank = useMemo(
    () => accounts.find((a) => a.id === 'city_bank') || null,
    [accounts]
  );

  const otherAccounts = useMemo(
    () => visibleAccounts.filter((a) => a.id !== 'city_bank'),
    [visibleAccounts]
  );

  const pendingSweepWallets = useMemo(
    () =>
      activeAccounts.filter(
        (a) =>
          a.id !== 'city_bank' &&
          a.role === 'collection_wallet' &&
          roundMoney2(a.currentBalance) > 0
      ),
    [activeAccounts]
  );

  const summary = useMemo(() => {
    const activeAll = accounts.filter((a) => a.active);
    const totalCashAll = roundMoney2(
      activeAll.reduce((sum, a) => sum + roundMoney2(a.currentBalance), 0)
    );
    const totalPendingToBank = roundMoney2(
      pendingSweepWallets.reduce((sum, a) => sum + roundMoney2(a.currentBalance), 0)
    );
    // Customer advance held sourced from existing atomic fin_summary/global (zero extra reads)
    const customerAdvanceHeld = settings.openingConfirmed
      ? roundMoney2(Math.max(0, summaryGlobal?.coa2100Balance ?? 0))
      : 0;
    const cityBankOwnMoney = cityBank
      ? roundMoney2(cityBank.currentBalance - customerAdvanceHeld)
      : 0;
    const totalOwnMoney = roundMoney2(totalCashAll - customerAdvanceHeld);

    return {
      totalCashAll,
      totalPendingToBank,
      customerAdvanceHeld,
      cityBankOwnMoney,
      totalOwnMoney,
    };
  }, [accounts, cityBank, pendingSweepWallets, settings.openingConfirmed, summaryGlobal]);

  const openSweepModal = (acc: FinAccount) => {
    setSweepTarget(acc);
    setSweepAmount(Math.max(0, roundMoney2(acc.currentBalance)));
    setSweepFee(0);
    setSweepDate(getDhakaIsoDate());
    setSweepNote('');
    setSweepAllowOverdraft(false);
    setSweepOverdraftReason('');
    setSweepError(null);
  };

  const handleConfirmSweep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sweepTarget) return;
    setSweepError(null);
    const amt = roundMoney2(sweepAmount ?? 0);
    const fee = roundMoney2(sweepFee ?? 0);
    const available = roundMoney2(sweepTarget.currentBalance);
    const totalDeducted = roundMoney2(amt + fee);

    if (!(amt > 0)) {
      setSweepError('পাঠানোর পরিমাণ শূন্যের বেশি হতে হবে।');
      return;
    }
    if (fee < 0) {
      setSweepError('চার্জ ঋণাত্মক হতে পারবে না।');
      return;
    }
    if (totalDeducted > available) {
      if (!sweepAllowOverdraft) {
        setSweepError(
          `পর্যাপ্ত ব্যালেন্স নেই: ${sweepTarget.name}-এ আছে ${fmt(available)}, প্রয়োজন ${fmt(totalDeducted)} (টাকা + চার্জ)।`
        );
        return;
      }
      if (!sweepOverdraftReason.trim()) {
        setSweepError('ওভারড্রাফ্ট ওভাররাইডের কারণ লিখতে হবে।');
        return;
      }
    }

    setSweepSubmitting(true);
    try {
      await postSweepToCityBankTransaction(
        {
          fromAccountId: sweepTarget.id,
          toAccountId: cityBank?.id || 'city_bank',
          amount: amt,
          fee,
          date: sweepDate,
          note: sweepNote,
          overdraftOverrideReason:
            totalDeducted > available && sweepAllowOverdraft
              ? sweepOverdraftReason.trim()
              : undefined,
        },
        user
      );
      setSweepTarget(null);
      const msg = `${sweepTarget.name} থেকে ${cityBank?.name || 'City Bank'}-এ ${fmt(amt)} পাঠানো হয়েছে${fee > 0 ? ` (চার্জ ${fmt(fee)})` : ''}।`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'City Bank-এ পাঠানো যায়নি।';
      setSweepError(msg);
      showToast(msg, 'error');
    } finally {
      setSweepSubmitting(false);
    }
  };

  const openTransferModal = (defaultFromId?: string) => {
    const firstActive = activeAccounts[0]?.id || '';
    const resolvedFrom =
      defaultFromId ||
      activeAccounts.find((a) => a.id !== 'city_bank')?.id ||
      firstActive;
    const resolvedTo =
      resolvedFrom === 'city_bank'
        ? activeAccounts.find((a) => a.id !== 'city_bank')?.id || ''
        : activeAccounts.some((a) => a.id === 'city_bank')
        ? 'city_bank'
        : activeAccounts.find((a) => a.id !== resolvedFrom)?.id || '';

    setFromId(resolvedFrom);
    setToId(resolvedTo);
    setTransferAmount(0);
    setTransferDate(getDhakaIsoDate());
    setTransferNote('');
    setTransferAllowOverdraft(false);
    setTransferOverdraftReason('');
    setTransferError(null);
    setTransferOpen(true);
  };

  const transferFromAccount = useMemo(
    () => accounts.find((a) => a.id === fromId) || null,
    [accounts, fromId]
  );
  const transferPredictedAfter = useMemo(() => {
    if (!transferFromAccount) return null;
    const amt = roundMoney2(transferAmount ?? 0);
    return roundMoney2(transferFromAccount.currentBalance - amt);
  }, [transferFromAccount, transferAmount]);
  const transferWillOverdraft =
    transferPredictedAfter !== null &&
    roundMoney2(transferAmount ?? 0) > 0 &&
    transferPredictedAfter < 0;

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    const amt = roundMoney2(transferAmount ?? 0);
    if (!fromId || !toId) {
      setTransferError('প্রেরক ও প্রাপক উভয় অ্যাকাউন্ট নির্বাচন করুন।');
      return;
    }
    if (fromId === toId) {
      setTransferError('একই অ্যাকাউন্টে ট্রান্সফার করা যাবে না।');
      return;
    }
    if (!(amt > 0)) {
      setTransferError('ট্রান্সফারের পরিমাণ শূন্যের বেশি দিন।');
      return;
    }
    if (transferWillOverdraft && !transferAllowOverdraft) {
      setTransferError(
        `${transferFromAccount?.name}-এ পর্যাপ্ত ব্যালেন্স নেই (পরে হবে ${fmt(transferPredictedAfter || 0)})।`
      );
      return;
    }
    if (transferAllowOverdraft && !transferOverdraftReason.trim()) {
      setTransferError('ওভারড্রাফ্ট ওভাররাইডের কারণ লিখুন।');
      return;
    }

    setTransferSubmitting(true);
    try {
      await postTransferTransaction(
        {
          fromAccountId: fromId,
          toAccountId: toId,
          amount: amt,
          date: transferDate,
          note: transferNote,
          overdraftOverrideReason:
            transferWillOverdraft && transferAllowOverdraft
              ? transferOverdraftReason.trim()
              : undefined,
        },
        user
      );
      setTransferOpen(false);
      const msg = `${fmt(amt)} ট্রান্সফার লেডজারে যুক্ত হয়েছে।`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      let msg = err?.message || 'ট্রান্সফার ব্যর্থ হয়েছে।';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain string
      }
      setTransferError(msg);
      showToast(msg, 'error');
    } finally {
      setTransferSubmitting(false);
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    if (!newAccName.trim()) {
      setAddError('অ্যাকাউন্টের নাম লিখুন।');
      return;
    }
    setAddSubmitting(true);
    try {
      const created = await createFinAccount(
        {
          name: newAccName,
          type: newAccType,
          role: newAccRole,
          openingBalance: newAccOpeningBal ?? 0,
          note: newAccNote,
        },
        user
      );
      setAddOpen(false);
      setNewAccName('');
      setNewAccNote('');
      setNewAccOpeningBal(0);
      const msg = `"${created.name}" অ্যাকাউন্ট তৈরি হয়েছে।`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'অ্যাকাউন্ট তৈরি করা যায়নি।';
      setAddError(msg);
      showToast(msg, 'error');
    } finally {
      setAddSubmitting(false);
    }
  };

  const openEditModal = (acc: FinAccount) => {
    setEditTarget(acc);
    setEditName(acc.name);
    setEditNote(acc.note || '');
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditError(null);
    if (!editName.trim()) {
      setEditError('অ্যাকাউন্টের নাম খালি রাখা যাবে না।');
      return;
    }
    setEditSubmitting(true);
    try {
      await updateFinAccount(
        editTarget.id,
        { name: editName, note: editNote },
        user
      );
      setEditTarget(null);
      const msg = `"${editName.trim()}" আপডেট হয়েছে।`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'আপডেট করা যায়নি।';
      setEditError(msg);
      showToast(msg, 'error');
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleToggleActive = async (acc: FinAccount) => {
    setErrorMsg(null);
    try {
      await updateFinAccount(acc.id, { active: !acc.active }, user);
      const msg = `${acc.name} ${acc.active ? 'নিষ্ক্রিয়' : 'সক্রিয়'} করা হয়েছে।`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'স্ট্যাটাস পরিবর্তন করা যায়নি।';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const renderAccountIcon = (type: FinAccountType) => {
    if (type === 'bank') return <Landmark size={15} />;
    if (type === 'cash') return <Wallet size={15} />;
    return <Smartphone size={15} />;
  };

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_accounts"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadData(true)}
        numberFormat={settings.numberFormat}
      />

      {toastMsg && (
        <div className="fin-enter flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-50/90 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[13px] font-medium text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 size={14} className="shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="fin-enter flex items-center gap-2 px-3.5 py-2 rounded-xl bg-rose-50/90 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[13px] font-medium text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Top 4 Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div className="fin-glass-card fin-enter rounded-xl px-3.5 py-3">
          <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
            মোট কোম্পানির টাকা
          </div>
          {loading && accounts.length === 0 ? (
            <div className="mt-1.5 h-6 w-24 rounded-md bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
          ) : (
            <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-slate-900 dark:text-slate-100">
              <AnimatedMoney value={summary.totalCashAll} format={settings.numberFormat} />
            </div>
          )}
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {formatCountDisplay(activeAccounts.length, settings.numberFormat)}টি সক্রিয় অ্যাকাউন্ট
          </div>
        </div>

        <div className="fin-glass-card fin-enter-d1 rounded-xl px-3.5 py-3">
          <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
            নিজের টাকা
          </div>
          {loading && accounts.length === 0 ? (
            <div className="mt-1.5 h-6 w-24 rounded-md bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
          ) : (
            <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-emerald-700 dark:text-emerald-400">
              <AnimatedMoney value={summary.totalOwnMoney} format={settings.numberFormat} />
            </div>
          )}
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            অগ্রিম বাদে নিট
          </div>
        </div>

        <div className="fin-glass-card fin-enter-d2 rounded-xl px-3.5 py-3">
          <div
            className="text-[12px] font-medium text-slate-600 dark:text-slate-400"
            title="প্রি-অর্ডার গ্রাহকের অগ্রিম (COA 2100)"
          >
            গ্রাহকের অগ্রিম
          </div>
          {loading && accounts.length === 0 ? (
            <div className="mt-1.5 h-6 w-24 rounded-md bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
          ) : (
            <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-amber-700 dark:text-amber-300">
              <AnimatedMoney value={summary.customerAdvanceHeld} format={settings.numberFormat} />
            </div>
          )}
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            প্রি-অর্ডার জমা
          </div>
        </div>

        <div className="fin-glass-card fin-enter-d3 rounded-xl px-3.5 py-3">
          <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
            ব্যাংকে যাওয়ার অপেক্ষায় থাকা ওয়ালেট
          </div>
          {loading && accounts.length === 0 ? (
            <div className="mt-1.5 h-6 w-24 rounded-md bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
          ) : (
            <div className="mt-0.5 text-[20px] sm:text-[22px] leading-tight font-semibold font-mono text-sky-700 dark:text-sky-400">
              <AnimatedMoney value={summary.totalPendingToBank} format={settings.numberFormat} />
            </div>
          )}
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            {formatCountDisplay(pendingSweepWallets.length, settings.numberFormat)}টি ওয়ালেটে
          </div>
        </div>
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h2 className="text-[16px] font-semibold text-slate-900 dark:text-white tracking-tight">
            অ্যাকাউন্টসমূহ
          </h2>
          <label className="inline-flex items-center gap-1.5 text-[12px] text-slate-600 dark:text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700 text-[#D4AF37]"
            />
            <span>নিষ্ক্রিয় দেখান</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="fin-btn-motion whitespace-nowrap"
            disabled={activeAccounts.length < 2}
            onClick={() => openTransferModal()}
            leftIcon={<ArrowLeftRight size={14} />}
          >
            ট্রান্সফার
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="fin-btn-motion whitespace-nowrap"
            onClick={() => {
              setAddError(null);
              setAddOpen(true);
            }}
            leftIcon={<Plus size={14} />}
          >
            অ্যাকাউন্ট যোগ করুন
          </Button>
        </div>
      </div>

      {loading && accounts.length === 0 ? (
        <div className="space-y-3">
          <div className="h-28 rounded-2xl fin-glass-card animate-pulse" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-28 rounded-xl fin-glass-card animate-pulse" />
            ))}
          </div>
        </div>
      ) : visibleAccounts.length === 0 ? (
        <div className="fin-glass-card rounded-2xl p-6">
          <EmptyState
            icon={<Landmark size={24} />}
            title="কোনো অ্যাকাউন্ট পাওয়া যায়নি"
            description="নতুন ব্যাংক বা MFS ওয়ালেট যোগ করতে উপরের 'অ্যাকাউন্ট যোগ করুন' বোতাম চাপুন।"
          />
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* City Bank Main Card */}
          {cityBank && (
            <div className="fin-glass-hero fin-enter rounded-2xl p-4 sm:p-5">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-2.5 min-w-0">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-slate-950 text-[#D4AF37] border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
                      <Landmark size={18} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <h3 className="text-[17px] sm:text-[18px] font-semibold text-slate-900 dark:text-white tracking-tight">
                          {cityBank.name}
                        </h3>
                        <span className="text-[12px] text-slate-500 dark:text-slate-400">
                          প্রধান ব্যাংক
                        </span>
                        {cityBank.currentBalance < 0 && (
                          <span className="text-[12px] font-semibold text-rose-600 dark:text-rose-400">
                            · ঋণাত্মক
                          </span>
                        )}
                        {!cityBank.active && (
                          <span className="text-[12px] text-slate-500">· নিষ্ক্রিয়</span>
                        )}
                      </div>
                      <p className="text-[12px] text-slate-500 dark:text-slate-400 tabular-nums">
                        প্রারম্ভিক ব্যালেন্স {fmt(cityBank.openingBalance)}
                      </p>
                    </div>
                  </div>

                  {/* Clean inline split without card-inside-card clutter */}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] pt-0.5">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-slate-500 dark:text-slate-400">নিজের টাকা:</span>
                      <span className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {fmt(summary.cityBankOwnMoney)}
                      </span>
                    </div>
                    <span className="hidden sm:inline text-slate-300 dark:text-slate-700">·</span>
                    <div
                      className="flex items-baseline gap-1.5"
                      title="প্রি-অর্ডার গ্রাহকের অগ্রিম (COA 2100)"
                    >
                      <span className="text-slate-500 dark:text-slate-400">গ্রাহকের অগ্রিম:</span>
                      <span className="font-mono font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                        {fmt(summary.customerAdvanceHeld)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row md:flex-col md:items-end justify-between gap-2.5 shrink-0">
                  <div className="md:text-right">
                    <div className="text-[12px] text-slate-500 dark:text-slate-400">
                      মোট ব্যালেন্স
                    </div>
                    <div
                      className={`text-[22px] sm:text-[24px] leading-tight font-semibold font-mono ${
                        cityBank.currentBalance < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      <AnimatedMoney value={cityBank.currentBalance} format={settings.numberFormat} />
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="xs"
                      className="fin-btn-motion whitespace-nowrap"
                      disabled={!cityBank.active || activeAccounts.length < 2}
                      onClick={() => openTransferModal(cityBank.id)}
                      leftIcon={<ArrowLeftRight size={12} />}
                    >
                      ট্রান্সফার
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="fin-btn-motion whitespace-nowrap"
                      onClick={() => openEditModal(cityBank)}
                      leftIcon={<Pencil size={12} />}
                    >
                      রিনেম
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Compact Wallet Cards Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {otherAccounts.map((acc) => {
              const isLegacyCash = acc.id === 'cash_in_hand';
              const isNeg = roundMoney2(acc.currentBalance) < 0;
              return (
                <div
                  key={acc.id}
                  className={`fin-glass-card fin-card-hover fin-enter rounded-xl p-3.5 flex flex-col justify-between gap-3 ${
                    !acc.active ? 'opacity-60' : ''
                  } ${
                    isNeg || isLegacyCash
                      ? 'border-rose-300/80 dark:border-rose-800/80'
                      : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-slate-100/90 dark:bg-slate-800/90 text-slate-700 dark:text-[#E2C255] flex items-center justify-center shrink-0">
                        {renderAccountIcon(acc.type)}
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-[14px] font-semibold text-slate-900 dark:text-white truncate">
                          {acc.name}
                        </h3>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {FIN_ACCOUNT_TYPE_BN[acc.type]}
                          {!acc.active ? ' · নিষ্ক্রিয়' : ''}
                          {isNeg ? ' · ঋণাত্মক' : ''}
                        </div>
                      </div>
                    </div>

                    <div
                      className={`text-[17px] leading-tight font-semibold font-mono text-right shrink-0 ${
                        isNeg
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      <AnimatedMoney value={acc.currentBalance} format={settings.numberFormat} />
                    </div>
                  </div>

                  {isLegacyCash && (
                    <div className="px-2.5 py-1.5 rounded-lg bg-rose-50/90 dark:bg-rose-950/40 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                      পুরোনো ক্যাশ ব্যালেন্স। রিভার্স করে ০ করে নিষ্ক্রিয় করুন।
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {cityBank && cityBank.active && !isLegacyCash && (
                        <Button
                          variant="primary"
                          size="xs"
                          className="fin-btn-motion whitespace-nowrap"
                          disabled={!acc.active || roundMoney2(acc.currentBalance) <= 0}
                          onClick={() => openSweepModal(acc)}
                          leftIcon={<ArrowUpRight size={12} />}
                        >
                          City Bank-এ পাঠান
                        </Button>
                      )}
                      {!isLegacyCash && (
                        <Button
                          variant="secondary"
                          size="xs"
                          className="fin-btn-motion whitespace-nowrap"
                          disabled={!acc.active || activeAccounts.length < 2}
                          onClick={() => openTransferModal(acc.id)}
                          leftIcon={<ArrowLeftRight size={12} />}
                        >
                          ট্রান্সফার
                        </Button>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(acc)}
                        title="রিনেম / এডিট"
                        aria-label={`${acc.name} রিনেম করুন`}
                        className="fin-btn-motion p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleActive(acc)}
                        title={acc.active ? 'নিষ্ক্রিয় করুন' : 'সক্রিয় করুন'}
                        aria-label={acc.active ? `${acc.name} নিষ্ক্রিয় করুন` : `${acc.name} সক্রিয় করুন`}
                        className="fin-btn-motion p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Power size={13} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Transfer Between Accounts Modal */}
      <Modal
        isOpen={transferOpen}
        onClose={() => !transferSubmitting && setTransferOpen(false)}
        title="অ্যাকাউন্টে ট্রান্সফার"
        subtitle="দুই অ্যাকাউন্টের ব্যালেন্স একসাথে ও নিরাপদে আপডেট হবে।"
        size="md"
      >
        <form onSubmit={handleSubmitTransfer} className="space-y-3">
          {transferError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[12px] font-medium text-rose-800 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{transferError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                কোন অ্যাকাউন্ট থেকে
              </label>
              <select
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-[13px] text-slate-900 dark:text-slate-100"
              >
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({fmt(acc.currentBalance)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                কোন অ্যাকাউন্টে
              </label>
              <select
                value={toId}
                onChange={(e) => setToId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-[13px] text-slate-900 dark:text-slate-100"
              >
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({fmt(acc.currentBalance)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                পরিমাণ
              </label>
              <NumberInput
                value={transferAmount}
                onChange={setTransferAmount}
                format={settings.numberFormat}
                min={0}
                ariaLabel="ট্রান্সফারের পরিমাণ"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                তারিখ
              </label>
              <input
                type="date"
                value={transferDate}
                onChange={(e) => setTransferDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] font-mono text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              নোট / রেফারেন্স
            </label>
            <input
              type="text"
              value={transferNote}
              onChange={(e) => setTransferNote(e.target.value)}
              placeholder="যেমন: দৈনিক bKash সেটেলমেন্ট"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          {transferWillOverdraft && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-[12px]">
              <div className="font-semibold text-rose-800 dark:text-rose-300">
                সতর্কতা: {transferFromAccount?.name}-এর ব্যালেন্স {fmt(transferPredictedAfter || 0)} হয়ে যাবে।
              </div>
              <label className="inline-flex items-center gap-2 font-medium text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={transferAllowOverdraft}
                  onChange={(e) => setTransferAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin ওভারড্রাফ্ট ওভাররাইড</span>
              </label>
              {transferAllowOverdraft && (
                <input
                  type="text"
                  value={transferOverdraftReason}
                  onChange={(e) => setTransferOverdraftReason(e.target.value)}
                  placeholder="কারণ লিখুন (বাধ্যতামূলক)..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[12px] text-slate-900 dark:text-slate-100"
                />
              )}
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={transferSubmitting}
              onClick={() => setTransferOpen(false)}
            >
              বাতিল
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              isLoading={transferSubmitting}
              leftIcon={<ArrowLeftRight size={14} />}
            >
              ট্রান্সফার নিশ্চিত করুন
            </Button>
          </div>
        </form>
      </Modal>

      {/* Add Account Modal */}
      <Modal
        isOpen={addOpen}
        onClose={() => !addSubmitting && setAddOpen(false)}
        title="নতুন অ্যাকাউন্ট যোগ করুন"
        subtitle="SAT-এর জন্য নতুন ব্যাংক, ক্যাশ বা MFS ওয়ালেট তৈরি করুন।"
        size="sm"
      >
        <form onSubmit={handleCreateAccount} className="space-y-3">
          {addError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[12px] font-medium text-rose-800 dark:text-rose-300">
              {addError}
            </div>
          )}

          <div>
            <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              অ্যাকাউন্টের নাম *
            </label>
            <input
              type="text"
              required
              value={newAccName}
              onChange={(e) => setNewAccName(e.target.value)}
              placeholder="যেমন: BRAC Bank বা Upay"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                ধরন
              </label>
              <select
                value={newAccType}
                onChange={(e) => setNewAccType(e.target.value as FinAccountType)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
              >
                <option value="bank">{FIN_ACCOUNT_TYPE_BN.bank}</option>
                <option value="cash">{FIN_ACCOUNT_TYPE_BN.cash}</option>
                <option value="mfs">{FIN_ACCOUNT_TYPE_BN.mfs}</option>
              </select>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                ভূমিকা
              </label>
              <select
                value={newAccRole}
                onChange={(e) => setNewAccRole(e.target.value as FinAccountRole)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
              >
                <option value="collection_wallet">{FIN_ACCOUNT_ROLE_BN.collection_wallet}</option>
                <option value="main_bank">{FIN_ACCOUNT_ROLE_BN.main_bank}</option>
                <option value="cash">{FIN_ACCOUNT_ROLE_BN.cash}</option>
                <option value="reserve">{FIN_ACCOUNT_ROLE_BN.reserve}</option>
                <option value="other">{FIN_ACCOUNT_ROLE_BN.other}</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              প্রারম্ভিক ব্যালেন্স (ঐচ্ছিক)
            </label>
            <NumberInput
              value={newAccOpeningBal}
              onChange={setNewAccOpeningBal}
              format={settings.numberFormat}
              min={0}
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              নোট
            </label>
            <input
              type="text"
              value={newAccNote}
              onChange={(e) => setNewAccNote(e.target.value)}
              placeholder="ঐচ্ছিক বিবরণ"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setAddOpen(false)}>
              বাতিল
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={addSubmitting}>
              তৈরি করুন
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit / Rename Account Modal */}
      <Modal
        isOpen={Boolean(editTarget)}
        onClose={() => !editSubmitting && setEditTarget(null)}
        title={`${editTarget?.name || 'অ্যাকাউন্ট'} রিনেম / এডিট`}
        subtitle="লেডজার ইতিহাস অক্ষত রাখতে অ্যাকাউন্ট মুছে ফেলা যায় না।"
        size="sm"
      >
        <form onSubmit={handleSaveEdit} className="space-y-3">
          {editError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[12px] font-medium text-rose-800 dark:text-rose-300">
              {editError}
            </div>
          )}

          <div>
            <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              প্রদর্শিত নাম *
            </label>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              নোট
            </label>
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditTarget(null)}>
              বাতিল
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={editSubmitting}>
              সংরক্ষণ করুন
            </Button>
          </div>
        </form>
      </Modal>

      {/* Sweep to City Bank Modal */}
      <Modal
        isOpen={Boolean(sweepTarget)}
        onClose={() => !sweepSubmitting && setSweepTarget(null)}
        title={`${sweepTarget?.name || 'ওয়ালেট'} থেকে ${cityBank?.name || 'City Bank'}-এ পাঠান`}
        subtitle="আয় বা ব্যয় না বাড়িয়েই টাকা ব্যাংকে যাবে। কোনো চার্জ থাকলে আলাদা ব্যয় হিসেবে যুক্ত হবে।"
        size="md"
      >
        {sweepTarget && (
          <form onSubmit={handleConfirmSweep} className="space-y-3">
            {sweepError && (
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[12px] font-medium text-rose-800 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{sweepError}</span>
              </div>
            )}

            {(() => {
              const currSrc = roundMoney2(sweepTarget.currentBalance);
              const currBank = roundMoney2(cityBank?.currentBalance ?? 0);
              const amt = roundMoney2(sweepAmount ?? 0);
              const fee = roundMoney2(sweepFee ?? 0);
              const totalDeduct = roundMoney2(amt + fee);
              const isOverdraft = totalDeduct > currSrc;
              const nextSrc = roundMoney2(currSrc - totalDeduct);
              const nextBank = roundMoney2(currBank + amt);

              return (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        পাঠানোর পরিমাণ *
                      </label>
                      <NumberInput
                        value={sweepAmount}
                        onChange={setSweepAmount}
                        format={settings.numberFormat}
                        min={0}
                        ariaLabel="পাঠানোর পরিমাণ"
                      />
                    </div>

                    <div>
                      <label
                        className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1"
                        title="MFS ট্রান্সফার চার্জ (COA 5150)"
                      >
                        ট্রান্সফার চার্জ (ঐচ্ছিক)
                      </label>
                      <NumberInput
                        value={sweepFee}
                        onChange={setSweepFee}
                        format={settings.numberFormat}
                        min={0}
                        ariaLabel="MFS ট্রান্সফার চার্জ"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        তারিখ
                      </label>
                      <input
                        type="date"
                        value={sweepDate}
                        onChange={(e) => setSweepDate(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        নোট / রেফারেন্স
                      </label>
                      <input
                        type="text"
                        value={sweepNote}
                        onChange={(e) => setSweepNote(e.target.value)}
                        placeholder="যেমন: দৈনিক bKash সেটেলমেন্ট"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  {/* Before / After Preview */}
                  <div
                    className={`rounded-xl border p-3 space-y-1.5 text-[13px] ${
                      isOverdraft
                        ? 'border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950'
                    }`}
                  >
                    <div className="font-semibold text-slate-800 dark:text-slate-100 text-[12px]">
                      আগে ও পরের ব্যালেন্স
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-300">{sweepTarget.name}</span>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          isOverdraft
                            ? 'text-rose-700 dark:text-rose-300'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {fmt(currSrc)} → {fmt(nextSrc)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-300">
                        {cityBank?.name || 'City Bank'}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {fmt(currBank)} → {fmt(nextBank)}
                      </span>
                    </div>
                    {fee > 0 && (
                      <div className="text-[11px] text-amber-800 dark:text-amber-300 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                        চার্জ {fmt(fee)} আলাদা ব্যয় হিসেবে {sweepTarget.name} থেকে কাটা হবে।
                      </div>
                    )}
                    {isOverdraft && (
                      <div className="space-y-2 pt-1.5 border-t border-rose-200 dark:border-rose-800">
                        <div className="text-[12px] font-medium text-rose-700 dark:text-rose-300">
                          {sweepTarget.name}-এ আছে {fmt(currSrc)}, প্রয়োজন {fmt(totalDeduct)}।
                        </div>
                        <label className="inline-flex items-center gap-2 text-[12px] font-medium text-rose-900 dark:text-rose-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={sweepAllowOverdraft}
                            onChange={(e) => setSweepAllowOverdraft(e.target.checked)}
                            className="rounded border-rose-400"
                          />
                          <span>Super Admin ওভারড্রাফ্ট ওভাররাইড</span>
                        </label>
                        {sweepAllowOverdraft && (
                          <input
                            type="text"
                            value={sweepOverdraftReason}
                            onChange={(e) => setSweepOverdraftReason(e.target.value)}
                            placeholder="কারণ লিখুন (বাধ্যতামূলক)..."
                            className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[12px] text-slate-900 dark:text-slate-100"
                          />
                        )}
                      </div>
                    )}
                  </div>

                  <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={sweepSubmitting}
                      onClick={() => setSweepTarget(null)}
                    >
                      বাতিল
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={(isOverdraft && !sweepAllowOverdraft) || !(amt > 0)}
                      isLoading={sweepSubmitting}
                      leftIcon={<ArrowUpRight size={14} />}
                    >
                      নিশ্চিত করুন
                    </Button>
                  </div>
                </>
              );
            })()}
          </form>
        )}
      </Modal>
    </div>
  );
};

export default FinanceAccountsView;
