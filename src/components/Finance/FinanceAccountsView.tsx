import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowUpRight,
  CheckCircle2,
  Landmark,
  Pencil,
  Plus,
  Power,
  ReceiptText,
  Smartphone,
  Wallet,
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
import { FinanceShell, type FinanceTabId } from './FinanceShell';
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

function getWalletCardTint(acc: FinAccount): { surface: string; badgeBg: string } {
  const key = `${acc.id} ${acc.name}`.toLowerCase();
  if (key.includes('bkash')) {
    return {
      surface:
        'bg-linear-to-br from-rose-500/[0.09] via-white/80 to-pink-500/[0.06] dark:from-rose-500/[0.14] dark:via-slate-900/80 dark:to-pink-950/30 border-rose-300/45 dark:border-rose-500/25',
      badgeBg: 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
    };
  }
  if (key.includes('nagad')) {
    return {
      surface:
        'bg-linear-to-br from-orange-500/[0.09] via-white/80 to-amber-500/[0.06] dark:from-orange-500/[0.14] dark:via-slate-900/80 dark:to-amber-950/30 border-orange-300/45 dark:border-orange-500/25',
      badgeBg: 'bg-orange-500/12 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300',
    };
  }
  if (key.includes('rocket')) {
    return {
      surface:
        'bg-linear-to-br from-violet-500/[0.09] via-white/80 to-purple-500/[0.06] dark:from-violet-500/[0.14] dark:via-slate-900/80 dark:to-purple-950/30 border-violet-300/45 dark:border-violet-500/25',
      badgeBg: 'bg-violet-500/12 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
    };
  }
  if (key.includes('upay')) {
    return {
      surface:
        'bg-linear-to-br from-sky-500/[0.09] via-white/80 to-cyan-500/[0.06] dark:from-sky-500/[0.14] dark:via-slate-900/80 dark:to-cyan-950/30 border-sky-300/45 dark:border-sky-500/25',
      badgeBg: 'bg-sky-500/12 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300',
    };
  }
  if (key.includes('redot')) {
    return {
      surface:
        'bg-linear-to-br from-emerald-500/[0.09] via-white/80 to-teal-500/[0.06] dark:from-emerald-500/[0.14] dark:via-slate-900/80 dark:to-teal-950/30 border-emerald-300/45 dark:border-emerald-500/25',
      badgeBg: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
    };
  }
  return {
    surface:
      'bg-linear-to-br from-amber-500/[0.06] via-white/80 to-slate-200/40 dark:from-[#D4AF37]/[0.10] dark:via-slate-900/80 dark:to-slate-950/60 border-slate-300/45 dark:border-slate-700/60',
    badgeBg: 'bg-slate-900/8 text-slate-700 dark:bg-[#D4AF37]/15 dark:text-[#E2C255]',
  };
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
      activeAccounts
        .filter(
          (a) =>
            a.id !== 'city_bank' &&
            a.role === 'collection_wallet' &&
            roundMoney2(a.currentBalance) > 0
        )
        .sort((a, b) => b.currentBalance - a.currentBalance),
    [activeAccounts]
  );

  const anySweepableAccounts = useMemo(
    () =>
      activeAccounts
        .filter((a) => a.id !== 'city_bank' && roundMoney2(a.currentBalance) > 0)
        .sort((a, b) => b.currentBalance - a.currentBalance),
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
    const customerAdvanceHeld = settings.openingConfirmed
      ? roundMoney2(Math.max(0, summaryGlobal?.coa2100Balance ?? 0))
      : 0;
    const cityBankOwnMoney = cityBank
      ? roundMoney2(cityBank.currentBalance - customerAdvanceHeld)
      : 0;
    const totalOwnMoney = roundMoney2(totalCashAll - customerAdvanceHeld);

    const ownPositive = Math.max(0, totalOwnMoney);
    const denom = ownPositive + customerAdvanceHeld;
    const ownSharePct = denom > 0 ? Math.min(100, Math.max(0, (ownPositive / denom) * 100)) : 100;
    const advanceSharePct = denom > 0 ? 100 - ownSharePct : 0;

    return {
      totalCashAll,
      totalPendingToBank,
      customerAdvanceHeld,
      cityBankOwnMoney,
      totalOwnMoney,
      ownSharePct,
      advanceSharePct,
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
          `পর্যাপ্ত ব্যালেন্স নেই: ${sweepTarget.name}-এ আছে ${fmt(available)}, প্রয়োজন ${fmt(totalDeducted)}।`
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
      await updateFinAccount(editTarget.id, { name: editName, note: editNote }, user);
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

  const renderWalletCard = (acc: FinAccount, staggerIdx: number, isCarousel = false) => {
    const isLegacyCash = acc.id === 'cash_in_hand';
    const isNeg = roundMoney2(acc.currentBalance) < 0;
    const pendingAmt = isNeg ? 0 : Math.max(0, roundMoney2(acc.currentBalance));
    const tint = getWalletCardTint(acc);
    const delayClass =
      staggerIdx === 0
        ? 'fin-enter'
        : staggerIdx === 1
        ? 'fin-enter-d1'
        : staggerIdx === 2
        ? 'fin-enter-d2'
        : 'fin-enter-d3';

    return (
      <div
        key={`${isCarousel ? 'm-' : 'd-'}${acc.id}`}
        className={`fin-card-hover ${delayClass} ${tint.surface} backdrop-blur-md border rounded-2xl p-4 flex flex-col justify-between gap-3.5 shadow-xs ${
          isCarousel ? 'min-w-[82%] sm:min-w-[300px] snap-center shrink-0' : ''
        } ${!acc.active ? 'opacity-60' : ''} ${
          isNeg || isLegacyCash ? 'border-rose-400/70 dark:border-rose-700/70' : ''
        }`}
      >
        {/* Wallet Top Strip */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${tint.badgeBg}`}>
              {renderAccountIcon(acc.type)}
            </div>
            <div className="min-w-0">
              <h3 className="text-[15px] font-bold text-slate-900 dark:text-white truncate">
                {acc.name}
              </h3>
              <div className="text-[11px] font-medium tracking-wide text-slate-500 dark:text-slate-400 truncate">
                {FIN_ACCOUNT_TYPE_BN[acc.type]}
                {!acc.active ? ' · নিষ্ক্রিয়' : ''}
                {isNeg ? ' · ঋণাত্মক' : ''}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => openEditModal(acc)}
              title="রিনেম / এডিট"
              aria-label={`${acc.name} রিনেম করুন`}
              className="fin-btn-motion w-10 h-10 inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-white/60 dark:hover:bg-slate-800/70 cursor-pointer"
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              onClick={() => void handleToggleActive(acc)}
              title={acc.active ? 'নিষ্ক্রিয় করুন' : 'সক্রিয় করুন'}
              aria-label={acc.active ? `${acc.name} নিষ্ক্রিয় করুন` : `${acc.name} সক্রিয় করুন`}
              className="fin-btn-motion w-10 h-10 inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-white/60 dark:hover:bg-slate-800/70 cursor-pointer"
            >
              <Power size={14} />
            </button>
          </div>
        </div>

        {/* Balance + Pending Sweep Readout */}
        <div className="space-y-1">
          <div
            className={`text-[22px] leading-tight font-bold font-mono tabular-nums ${
              isNeg ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'
            }`}
          >
            <AnimatedMoney value={acc.currentBalance} format={settings.numberFormat} />
          </div>
          <div className="text-[12px] text-slate-600 dark:text-slate-300 tabular-nums">
            অপেক্ষায়{' '}
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {fmt(pendingAmt)}
            </span>
          </div>
        </div>

        {isLegacyCash && (
          <div className="px-2.5 py-1.5 rounded-xl bg-rose-50/90 dark:bg-rose-950/40 text-[11px] font-medium text-rose-700 dark:text-rose-300">
            পুরোনো ক্যাশ ব্যালেন্স। রিভার্স করে ০ করে নিষ্ক্রিয় করুন।
          </div>
        )}

        {/* Wallet Action Bar */}
        <div className="pt-2.5 border-t border-slate-300/40 dark:border-slate-700/50 flex flex-wrap items-center gap-1.5">
          {cityBank && cityBank.active && !isLegacyCash && (
            <button
              type="button"
              disabled={!acc.active || roundMoney2(acc.currentBalance) <= 0}
              onClick={() => openSweepModal(acc)}
              className="fin-btn-motion inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[12px] font-semibold bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <ArrowUpRight size={13} />
              <span>City Bank-এ পাঠান</span>
            </button>
          )}
          {!isLegacyCash && (
            <button
              type="button"
              disabled={!acc.active || activeAccounts.length < 2}
              onClick={() => openTransferModal(acc.id)}
              className="fin-btn-motion inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[12px] font-semibold bg-white/75 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 border border-slate-300/50 dark:border-slate-700/60 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <ArrowLeftRight size={12} />
              <span>ট্রান্সফার</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderCityBankVaultCard = (isCarousel = false) => {
    if (!cityBank) return null;
    const isNeg = roundMoney2(cityBank.currentBalance) < 0;
    return (
      <div
        className={`fin-vault-card fin-card-hover fin-enter rounded-3xl p-5 flex flex-col justify-between gap-5 text-white relative overflow-hidden ${
          isCarousel ? 'min-w-[88%] snap-center shrink-0' : 'h-full'
        } ${!cityBank.active ? 'opacity-65' : ''}`}
      >
        {/* Subtle top brass accent hairline */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 inset-x-0 h-[1px] bg-linear-to-r from-transparent via-[#E2C255]/70 to-transparent"
        />

        {/* Bank Card Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#D4AF37]/15 border border-[#D4AF37]/45 text-[#E2C255] flex items-center justify-center shrink-0">
              <Landmark size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-[18px] font-bold tracking-tight text-white truncate">
                {cityBank.name}
              </h3>
              <div className="text-[11px] uppercase tracking-wider text-slate-300/80">
                প্রধান ব্যাংক
                {isNeg ? ' · ঋণাত্মক' : ''}
                {!cityBank.active ? ' · নিষ্ক্রিয়' : ''}
              </div>
            </div>
          </div>

          {/* Minimalist metallic card chip motif */}
          <div
            aria-hidden="true"
            className="w-8 h-6 rounded-md border border-[#E2C255]/45 bg-linear-to-br from-[#E2C255]/25 to-transparent shrink-0"
          />
        </div>

        {/* Main Vault Balance */}
        <div className="space-y-2.5">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-slate-400">
              বর্তমান ব্যালেন্স
            </div>
            <div
              className={`mt-1 text-[26px] sm:text-[28px] leading-tight font-bold font-mono tabular-nums ${
                isNeg ? 'text-rose-300' : 'text-white'
              }`}
            >
              <AnimatedMoney value={cityBank.currentBalance} format={settings.numberFormat} />
            </div>
          </div>

          <div className="pt-2.5 border-t border-white/10 space-y-1 text-[12px] tabular-nums">
            <div className="flex items-center justify-between text-slate-300">
              <span>নিজের টাকা</span>
              <span className="font-semibold text-emerald-300">
                {fmt(summary.cityBankOwnMoney)}
              </span>
            </div>
            <div
              className="flex items-center justify-between text-slate-300"
              title="প্রি-অর্ডার গ্রাহকের অগ্রিম (COA 2100)"
            >
              <span>গ্রাহকের অগ্রিম</span>
              <span className="font-semibold text-[#E2C255]">
                {fmt(summary.customerAdvanceHeld)}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>অপেক্ষায়</span>
              <span className="font-medium text-slate-200">{fmt(0)}</span>
            </div>
          </div>
        </div>

        {/* Vault Card Actions */}
        <div className="pt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!cityBank.active || activeAccounts.length < 2}
            onClick={() => openTransferModal(cityBank.id)}
            className="fin-btn-motion inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-semibold bg-[#D4AF37] text-slate-950 disabled:opacity-40 cursor-pointer whitespace-nowrap"
          >
            <ArrowLeftRight size={13} />
            <span>ট্রান্সফার</span>
          </button>
          <button
            type="button"
            onClick={() => openEditModal(cityBank)}
            className="fin-btn-motion inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-semibold bg-white/10 hover:bg-white/16 text-slate-100 border border-white/15 cursor-pointer whitespace-nowrap"
          >
            <Pencil size={12} />
            <span>রিনেম</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <FinanceShell
      activeTab="fin_accounts"
      onNavigate={onNavigate}
      loading={loading}
      onRefresh={() => void loadData(true)}
    >
      <div className="space-y-4 sm:space-y-5">
        {toastMsg && (
          <div className="fin-enter flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800 text-[13px] font-medium text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 size={15} className="shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div className="fin-enter flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-rose-50/90 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800 text-[13px] font-medium text-rose-800 dark:text-rose-300">
            <AlertCircle size={15} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* (ক) Hero Panel: মোট কোম্পানির টাকা */}
        <section className="fin-glass-hero fin-enter rounded-3xl p-4 sm:p-6">
          {loading && accounts.length === 0 ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
              <div className="lg:col-span-7 space-y-3">
                <div className="h-3.5 w-32 rounded-md fin-skeleton" />
                <div className="h-9 w-48 rounded-lg fin-skeleton" />
                <div className="h-2 w-full rounded-full fin-skeleton" />
              </div>
              <div className="lg:col-span-5 grid grid-cols-2 gap-4">
                <div className="h-14 rounded-xl fin-skeleton" />
                <div className="h-14 rounded-xl fin-skeleton" />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
              {/* Primary Treasury Figure & Split Bar */}
              <div className="lg:col-span-7 space-y-3.5">
                <div>
                  <div className="text-[11px] sm:text-[12px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                    মোট কোম্পানির টাকা
                  </div>
                  <div className="mt-1 text-[26px] sm:text-[32px] leading-tight font-bold font-mono tabular-nums text-slate-950 dark:text-white">
                    <AnimatedMoney value={summary.totalCashAll} format={settings.numberFormat} />
                  </div>
                </div>

                {/* Thin Proportional Split Bar: নিজের টাকা vs গ্রাহকের অগ্রিম */}
                <div className="space-y-2 max-w-xl">
                  <div
                    role="img"
                    aria-label="নিজের টাকা বনাম গ্রাহকের অগ্রিম অনুপাত"
                    className="h-2 rounded-full bg-slate-200/80 dark:bg-slate-800/90 overflow-hidden flex"
                  >
                    <div
                      style={{ width: `${summary.ownSharePct}%` }}
                      className="h-full bg-linear-to-r from-emerald-600 to-emerald-500 fin-bar-fill"
                    />
                    {summary.advanceSharePct > 0 && (
                      <div
                        style={{ width: `${summary.advanceSharePct}%` }}
                        className="h-full bg-linear-to-r from-amber-500 to-[#D4AF37] fin-bar-fill"
                      />
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] sm:text-[13px] tabular-nums">
                    <div className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                      <span className="text-slate-600 dark:text-slate-400">নিজের টাকা</span>
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">
                        {fmt(summary.totalOwnMoney)}
                      </span>
                    </div>
                    <div
                      className="inline-flex items-center gap-1.5"
                      title="প্রি-অর্ডার গ্রাহকের অগ্রিম (COA 2100)"
                    >
                      <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />
                      <span className="text-slate-600 dark:text-slate-400">গ্রাহকের অগ্রিম</span>
                      <span className="font-bold text-amber-700 dark:text-[#E2C255]">
                        {fmt(summary.customerAdvanceHeld)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Side Compact Treasury Metrics */}
              <div className="lg:col-span-5 lg:border-l border-slate-300/50 dark:border-slate-700/60 lg:pl-6 grid grid-cols-2 gap-4 pt-3 lg:pt-0 border-t lg:border-t-0">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    ব্যাংকে যাওয়ার অপেক্ষায় ওয়ালেট
                  </div>
                  <div className="mt-1 text-[20px] sm:text-[22px] leading-tight font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400">
                    <AnimatedMoney value={summary.totalPendingToBank} format={settings.numberFormat} />
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {formatCountDisplay(pendingSweepWallets.length, settings.numberFormat)}টি কালেকশন ওয়ালেট
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    সক্রিয় অ্যাকাউন্ট
                  </div>
                  <div className="mt-1 text-[20px] sm:text-[22px] leading-tight font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                    {formatCountDisplay(activeAccounts.length, settings.numberFormat)}টি
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    ব্যাংক ও ওয়ালেট চালু
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* (খ) দ্রুত কাজ সারি */}
        <section aria-label="দ্রুত কাজ" className="fin-enter fin-enter-d1">
          <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar pb-0.5">
            <button
              type="button"
              disabled={activeAccounts.length < 2}
              onClick={() => openTransferModal()}
              className="fin-glass-card fin-btn-motion inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl text-[13px] font-semibold text-slate-800 dark:text-slate-100 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
            >
              <ArrowLeftRight size={14} className="text-[#93741E] dark:text-[#E2C255]" />
              <span>ট্রান্সফার</span>
            </button>

            <button
              type="button"
              disabled={!cityBank?.active || anySweepableAccounts.length === 0}
              title={
                anySweepableAccounts.length === 0
                  ? 'City Bank-এ পাঠানোর মতো ওয়ালেট ব্যালেন্স নেই'
                  : 'ওয়ালেট থেকে City Bank-এ পাঠান'
              }
              onClick={() => {
                const target = pendingSweepWallets[0] || anySweepableAccounts[0];
                if (target) openSweepModal(target);
              }}
              className="fin-btn-motion inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl text-[13px] font-semibold bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0 shadow-xs"
            >
              <ArrowUpRight size={14} />
              <span>City Bank-এ সুইপ</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('fin_income_expense')}
              className="fin-glass-card fin-btn-motion inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl text-[13px] font-semibold text-slate-800 dark:text-slate-100 cursor-pointer whitespace-nowrap shrink-0"
            >
              <ReceiptText size={14} className="text-[#93741E] dark:text-[#E2C255]" />
              <span>খরচ যোগ</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setAddError(null);
                setAddOpen(true);
              }}
              className="fin-glass-card fin-btn-motion inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl text-[13px] font-semibold text-slate-800 dark:text-slate-100 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus size={14} className="text-[#93741E] dark:text-[#E2C255]" />
              <span>অ্যাকাউন্ট যোগ</span>
            </button>
          </div>
        </section>

        {/* (গ) ব্যাংক ও ওয়ালেট কার্ডসমূহ (অসমমিত Bento গ্রিড + মোবাইল ক্যারোসেল) */}
        <section className="space-y-3 fin-enter fin-enter-d2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
              অ্যাকাউন্ট ও ওয়ালেট কার্ড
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

          {loading && accounts.length === 0 ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 h-60 rounded-3xl fin-skeleton" />
              <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-36 rounded-2xl fin-skeleton" />
                ))}
              </div>
            </div>
          ) : visibleAccounts.length === 0 ? (
            <div className="fin-glass-card rounded-3xl p-6">
              <EmptyState
                icon={<Landmark size={24} />}
                title="কোনো অ্যাকাউন্ট পাওয়া যায়নি"
                description="উপরের 'অ্যাকাউন্ট যোগ' বোতাম চেপে নতুন ব্যাংক বা ওয়ালেট যোগ করুন।"
              />
            </div>
          ) : (
            <>
              {/* Mobile Swipeable Card Carousel */}
              <div className="md:hidden space-y-2">
                <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-2 -mx-1 px-1 no-scrollbar">
                  {renderCityBankVaultCard(true)}
                  {otherAccounts.map((acc, idx) => renderWalletCard(acc, idx, true))}
                </div>
                {visibleAccounts.length > 1 && (
                  <div className="text-center text-[11px] text-slate-500 dark:text-slate-400">
                    ← কার্ড দেখতে পাশে সোয়াইপ করুন →
                  </div>
                )}
              </div>

              {/* Desktop Asymmetric Bento Grid */}
              <div className="hidden md:grid md:grid-cols-12 gap-4 items-stretch">
                {cityBank && (
                  <div className="md:col-span-5 lg:col-span-5">
                    {renderCityBankVaultCard(false)}
                  </div>
                )}

                <div
                  className={`${
                    cityBank ? 'md:col-span-7 lg:col-span-7' : 'md:col-span-12'
                  } grid grid-cols-1 sm:grid-cols-2 gap-3.5 content-start`}
                >
                  {otherAccounts.map((acc, idx) => renderWalletCard(acc, idx, false))}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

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

            {anySweepableAccounts.length > 1 && (
              <div>
                <label className="block text-[12px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                  কোন ওয়ালেট থেকে
                </label>
                <select
                  value={sweepTarget.id}
                  onChange={(e) => {
                    const nextAcc = activeAccounts.find((a) => a.id === e.target.value);
                    if (nextAcc) {
                      setSweepTarget(nextAcc);
                      setSweepAmount(Math.max(0, roundMoney2(nextAcc.currentBalance)));
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-[13px] text-slate-900 dark:text-slate-100"
                >
                  {anySweepableAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({fmt(acc.currentBalance)})
                    </option>
                  ))}
                </select>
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
    </FinanceShell>
  );
};

export default FinanceAccountsView;
