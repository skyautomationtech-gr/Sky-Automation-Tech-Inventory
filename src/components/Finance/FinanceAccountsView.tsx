import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Landmark,
  Wallet,
  Smartphone,
  ArrowLeftRight,
  ArrowUpRight,
  HandCoins,
  Plus,
  Pencil,
  Power,
  AlertCircle,
  ClipboardCheck,
  CheckCircle2,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  ArrowRight,
  RotateCcw,
  Search,
} from 'lucide-react';
import type {
  FinAccount,
  FinAccountRole,
  FinAccountType,
  FinBalanceIntegrityReport,
  FinGlobalSummaryDoc,
  FinReceivableEntry,
  FinReceivableType,
  FinSettings,
  UserProfile,
} from '../../types';
import {
  createFinAccount,
  getDefaultFinSettings,
  getFinAccounts,
  getFinReceivables,
  getFinSettings,
  getFinSummaryGlobal,
  postReceivableAdjustmentTransaction,
  postSweepToCityBankTransaction,
  postTransferTransaction,
  rebuildFinSummariesFromLedgerBounded,
  recordReceivableReceivedTransaction,
  runManualBalanceIntegrityCheck,
  updateFinAccount,
} from '../../finance/finDb';
import {
  applyDec6CorrectionBatch,
  applyRecomputeBalancesBatch,
  buildDec6CorrectionPreview,
  buildRecomputeBalancesPreview,
  DEC_6_DATE,
  ESTIMATED_FORENSIC_READS,
  runBoundedFinanceForensics,
  type Dec6CorrectionPreview,
  type FinanceForensicReport,
  type RecomputeBalancesPreview,
} from '../../finance/finForensics';
import { FINANCE_OPENING_DATE } from '../../finance/openingDefaults';
import { formatBDTAmount, roundMoney2 } from '../../finance/format';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { Badge, Button, Card, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';
import { NumberInput } from './NumberInput';

interface FinanceAccountsViewProps {
  user: UserProfile;
  onNavigate: (tab: FinanceTabId) => void;
}

const ACCOUNT_TYPE_LABELS: Record<FinAccountType, string> = {
  bank: 'Bank',
  cash: 'Cash',
  mfs: 'MFS / Wallet',
};

const ACCOUNT_ROLE_LABELS: Record<FinAccountRole, string> = {
  main_bank: 'Main Settlement Bank',
  cash: 'Cash Drawer',
  collection_wallet: 'Collection Wallet',
  reserve: 'Reserve',
  other: 'Other',
};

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

  // Manual Bounded Balance Integrity, Recompute & Summary Rebuild Panel (Zero reads until triggered)
  const [integrityOpen, setIntegrityOpen] = useState(false);
  const [auditStartDate, setAuditStartDate] = useState(FINANCE_OPENING_DATE);
  const [auditEndDate, setAuditEndDate] = useState(() => getDhakaIsoDate());
  const [auditMaxDocs, setAuditMaxDocs] = useState<number>(200);
  const [auditRunning, setAuditRunning] = useState(false);
  const [rebuildRunning, setRebuildRunning] = useState(false);
  const [integrityReport, setIntegrityReport] = useState<FinBalanceIntegrityReport | null>(null);
  const [confirmScannerModal, setConfirmScannerModal] = useState<'integrity' | 'rebuild' | 'forensics' | null>(null);
  const [recomputePreview, setRecomputePreview] = useState<RecomputeBalancesPreview | null>(null);
  const [recomputeReason, setRecomputeReason] = useState('Reconcile stored account & summary balances to immutable fin_ledger truth');
  const [recomputeApplying, setRecomputeApplying] = useState(false);

  // Bounded Read-Only Forensic Inspector & Dec 6 Correction Panel (Zero reads until triggered)
  const [forensicOpen, setForensicOpen] = useState(false);
  const [forensicFromDate, setForensicFromDate] = useState(FINANCE_OPENING_DATE);
  const [forensicOrderDate, setForensicOrderDate] = useState(DEC_6_DATE);
  const [forensicRunning, setForensicRunning] = useState(false);
  const [forensicReport, setForensicReport] = useState<FinanceForensicReport | null>(null);
  const [selectedReverseIds, setSelectedReverseIds] = useState<string[]>([]);
  const [corrOrderId, setCorrOrderId] = useState<string>('');
  const [corrCourierId, setCorrCourierId] = useState<string>('carrybee');
  const [corrSettleDate, setCorrSettleDate] = useState<string>(DEC_6_DATE);
  const [corrDestAccountId, setCorrDestAccountId] = useState<string>('bkash');
  const [corrBrand, setCorrBrand] = useState<string>('GZ');
  const [corrInvoiceTotal, setCorrInvoiceTotal] = useState<number | null>(570);
  const [corrDeliveryBilled, setCorrDeliveryBilled] = useState<number | null>(70);
  const [corrCourierFee, setCorrCourierFee] = useState<number | null>(60);
  const [corrActualReceived, setCorrActualReceived] = useState<number | null>(510);
  const [corrCogsTotal, setCorrCogsTotal] = useState<number | null>(243);
  const [corrReconcileDrift, setCorrReconcileDrift] = useState<boolean>(true);
  const [corrReason, setCorrReason] = useState<string>(
    'Fix 2026-12-06 GadgetZu ৳570 COD settlement (৳510 to bKash, ৳60 fee), reverse Cash in Hand -৳70 & erroneous City Bank outflows, and deactivate Cash in Hand'
  );
  const [corrPreview, setCorrPreview] = useState<Dec6CorrectionPreview | null>(null);
  const [corrApplying, setCorrApplying] = useState(false);

  // Lazy-loaded Other Receivables & Opening Dues panel (zero extra reads on initial Accounts open)
  const [receivablesOpen, setReceivablesOpen] = useState(false);
  const [receivables, setReceivables] = useState<FinReceivableEntry[]>([]);
  const [receivablesLoading, setReceivablesLoading] = useState(false);
  const [recModalOpen, setRecModalOpen] = useState(false);
  const [editingRec, setEditingRec] = useState<FinReceivableEntry | null>(null);
  const [recType, setRecType] = useState<FinReceivableType>('other_receivable');
  const [recPerson, setRecPerson] = useState('');
  const [recDesc, setRecDesc] = useState('');
  const [recAmount, setRecAmount] = useState<number | null>(0);
  const [recFundingId, setRecFundingId] = useState<string>('opening_adjustment');
  const [recDate, setRecDate] = useState(() => getDhakaIsoDate());
  const [recNote, setRecNote] = useState('');
  const [recSubmitting, setRecSubmitting] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);

  // Record Received Modal state
  const [receiveTarget, setReceiveTarget] = useState<FinReceivableEntry | null>(null);
  const [receiveAmount, setReceiveAmount] = useState<number | null>(0);
  const [receiveAccountId, setReceiveAccountId] = useState('city_bank');
  const [receiveDate, setReceiveDate] = useState(() => getDhakaIsoDate());
  const [receiveNote, setReceiveNote] = useState('');
  const [receiveSubmitting, setReceiveSubmitting] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);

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
        if (loadedSettings.openingDate) {
          setAuditStartDate((prev) =>
            prev === FINANCE_OPENING_DATE ? loadedSettings.openingDate || FINANCE_OPENING_DATE : prev
          );
        }
      } catch (err: any) {
        const msg = err?.message || 'Failed to load Finance accounts.';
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

  const loadReceivables = useCallback(
    async (forceRefresh = false) => {
      setReceivablesLoading(true);
      try {
        const rows = await getFinReceivables({ forceRefresh });
        setReceivables(rows);
      } catch (err: any) {
        showToast(err?.message || 'Failed to load receivables.', 'error');
      } finally {
        setReceivablesLoading(false);
      }
    },
    [showToast]
  );

  const handleToggleReceivablesPanel = () => {
    const next = !receivablesOpen;
    setReceivablesOpen(next);
    if (next && receivables.length === 0) {
      void loadReceivables(false);
    }
  };

  const openReceivableModal = (rec: FinReceivableEntry | null) => {
    setEditingRec(rec);
    setRecType(rec?.type || 'other_receivable');
    setRecPerson(rec?.personName || '');
    setRecDesc(rec?.description || '');
    setRecAmount(rec?.amount ?? 0);
    setRecFundingId('opening_adjustment');
    setRecDate(getDhakaIsoDate());
    setRecNote('');
    setRecError(null);
    setRecModalOpen(true);
  };

  const handleSaveReceivable = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecError(null);
    if (!recPerson.trim()) {
      setRecError('Party or person name is required.');
      return;
    }
    const targetAmt = roundMoney2(recAmount ?? 0);
    if (targetAmt < 0) {
      setRecError('Amount cannot be negative.');
      return;
    }
    setRecSubmitting(true);
    try {
      const res = await postReceivableAdjustmentTransaction(
        {
          id: editingRec?.id,
          type: recType,
          personName: recPerson,
          description: recDesc || recPerson,
          targetAmount: targetAmt,
          fundingAccountId: recFundingId === 'opening_adjustment' ? null : recFundingId,
          date: recDate,
          note: recNote,
        },
        user
      );
      setRecModalOpen(false);
      const msg = `Ledger updated for ${res.receivable.personName} (${fmt(res.receivable.amount ?? 0)}).`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await Promise.all([loadReceivables(true), loadData(true)]);
    } catch (err: any) {
      const msg = err?.message || 'Failed to post receivable ledger adjustment.';
      setRecError(msg);
      showToast(msg, 'error');
    } finally {
      setRecSubmitting(false);
    }
  };

  const openReceiveModal = (rec: FinReceivableEntry) => {
    setReceiveTarget(rec);
    setReceiveAmount(Math.max(0, roundMoney2(rec.amount ?? 0)));
    setReceiveAccountId(activeAccounts.some((a) => a.id === 'city_bank') ? 'city_bank' : activeAccounts[0]?.id || '');
    setReceiveDate(getDhakaIsoDate());
    setReceiveNote('');
    setReceiveError(null);
  };

  const handleConfirmReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiveTarget) return;
    setReceiveError(null);
    const amt = roundMoney2(receiveAmount ?? 0);
    if (!(amt > 0)) {
      setReceiveError('Enter received amount greater than zero.');
      return;
    }
    setReceiveSubmitting(true);
    try {
      const res = await recordReceivableReceivedTransaction(
        {
          receivableId: receiveTarget.id,
          receivedAmount: amt,
          depositAccountId: receiveAccountId,
          date: receiveDate,
          note: receiveNote,
        },
        user
      );
      setReceiveTarget(null);
      const msg = `Received ${fmt(amt)} from ${res.receivable.personName} via ledger.`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await Promise.all([loadReceivables(true), loadData(true)]);
    } catch (err: any) {
      const msg = err?.message || 'Failed to record receivable collection.';
      setReceiveError(msg);
      showToast(msg, 'error');
    } finally {
      setReceiveSubmitting(false);
    }
  };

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
    // Customer advance held dynamically sourced from atomic `fin_summary/global` (COA 2100 balance)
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
      setSweepError('Sweep amount must be greater than zero.');
      return;
    }
    if (fee < 0) {
      setSweepError('Fee cannot be negative.');
      return;
    }
    if (totalDeducted > available) {
      if (!sweepAllowOverdraft) {
        setSweepError(
          `Overdraft blocked: ${sweepTarget.name} has ${fmt(available)}, which is less than ${fmt(totalDeducted)} (sweep + fee). Enable Super Admin override if intentional.`
        );
        return;
      }
      if (!sweepOverdraftReason.trim()) {
        setSweepError('Please enter a mandatory Super Admin overdraft override reason.');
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
      const msg = `Moved ${fmt(amt)} from ${sweepTarget.name} to ${cityBank?.name || 'City Bank'}${fee > 0 ? ` (+ ${fmt(fee)} fee)` : ''}.`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'Sweep failed.';
      setSweepError(msg);
      showToast(msg, 'error');
    } finally {
      setSweepSubmitting(false);
    }
  };

  const openTransferModal = (defaultFromId?: string) => {
    const firstActive = activeAccounts[0]?.id || '';
    const resolvedFrom = defaultFromId || (activeAccounts.find((a) => a.id !== 'city_bank')?.id || firstActive);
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
      setTransferError('Select both source and destination accounts.');
      return;
    }
    if (fromId === toId) {
      setTransferError('Source and destination accounts cannot be the same.');
      return;
    }
    if (!(amt > 0)) {
      setTransferError('Enter a transfer amount greater than zero.');
      return;
    }
    if (transferWillOverdraft && !transferAllowOverdraft) {
      setTransferError(
        `Insufficient balance in ${transferFromAccount?.name} (becomes ${fmt(transferPredictedAfter || 0)}). Enable Super Admin override below if intentional.`
      );
      return;
    }
    if (transferAllowOverdraft && !transferOverdraftReason.trim()) {
      setTransferError('Mandatory Super Admin overdraft override reason is required.');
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
      const msg = `Transfer of ${fmt(amt)} posted to ledger.`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      let msg = err?.message || 'Transfer failed.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain error string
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
      setAddError('Account name is required.');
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
      const msg = `Account "${created.name}" created.`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'Failed to create account.';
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
      setEditError('Account name cannot be empty.');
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
      const msg = `Updated "${editName.trim()}".`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'Failed to update account.';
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
      const msg = `${acc.name} ${acc.active ? 'deactivated' : 'reactivated'}.`;
      setToastMsg(msg);
      showToast(msg, 'success');
      await loadData(true);
    } catch (err: any) {
      const msg = err?.message || 'Could not update account status.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  const handleRunIntegrityAudit = async () => {
    if (auditRunning) return;
    setConfirmScannerModal(null);
    setAuditRunning(true);
    try {
      const report = await runManualBalanceIntegrityCheck({
        startDate: auditStartDate,
        endDate: auditEndDate,
        maxDocs: auditMaxDocs,
      });
      setIntegrityReport(report);
      showToast(
        `Scanned ${report.scannedEntries} ledger entries (${report.accountChecks.filter((a) => a.hasDrift).length} drifted accounts).`,
        report.unbalancedEntriesCount > 0 || report.accountChecks.some((a) => a.hasDrift) ? 'warning' : 'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Balance integrity check failed.', 'error');
    } finally {
      setAuditRunning(false);
    }
  };

  const handleRunSummaryRebuild = async () => {
    if (rebuildRunning) return;
    setConfirmScannerModal(null);
    setRebuildRunning(true);
    try {
      const res = await rebuildFinSummariesFromLedgerBounded({
        startDate: auditStartDate,
        endDate: auditEndDate,
        maxDocs: auditMaxDocs,
        user,
      });
      showToast(
        `Rebuilt ${res.updatedDailyDocs} daily summaries from ${res.scannedEntries} ledger entries${res.rebuiltGlobal ? ' + global summary' : ''}.`,
        'success'
      );
      await loadData(true);
    } catch (err: any) {
      showToast(err?.message || 'Summary rebuild failed.', 'error');
    } finally {
      setRebuildRunning(false);
    }
  };

  const handleOpenRecomputePreview = () => {
    if (!integrityReport) return;
    try {
      const preview = buildRecomputeBalancesPreview(integrityReport);
      setRecomputePreview(preview);
    } catch (err: any) {
      showToast(err?.message || 'Cannot build Recompute preview.', 'error');
    }
  };

  const handleApplyRecomputeBalances = async () => {
    if (!integrityReport || recomputeApplying) return;
    setRecomputeApplying(true);
    try {
      const res = await applyRecomputeBalancesBatch({
        report: integrityReport,
        reason: recomputeReason,
        user,
      });
      showToast(
        `Recomputed ${res.updatedAccounts} account(s) and ${res.updatedDailyDocs} daily summaries from fin_ledger.`,
        'success'
      );
      setRecomputePreview(null);
      await loadData(true);
      await handleRunIntegrityAudit();
    } catch (err: any) {
      showToast(err?.message || 'Failed to recompute balances from ledger.', 'error');
    } finally {
      setRecomputeApplying(false);
    }
  };

  const handleRunForensicScan = async () => {
    if (forensicRunning) return;
    setConfirmScannerModal(null);
    setForensicRunning(true);
    try {
      const report = await runBoundedFinanceForensics({
        fromDate: forensicFromDate || FINANCE_OPENING_DATE,
        targetOrderDate: forensicOrderDate || DEC_6_DATE,
      });
      setForensicReport(report);
      const defaultRev = new Set<string>([
        ...report.cashInHandActiveEntries.map((r) => r.entry.id),
        ...report.suggested1160OutflowIds,
      ]);
      setSelectedReverseIds(Array.from(defaultRev));
      const matched = report.dec6Orders.find((o) => o.order.id === report.recommendedDec6OrderId);
      setCorrOrderId(report.recommendedDec6OrderId || '');
      if (matched) {
        const extCourier = report.couriers.find(
          (c) => c.deliveryType === 'external_courier' && c.name.toLowerCase() === matched.resolvedCourierName.toLowerCase()
        );
        if (extCourier) setCorrCourierId(extCourier.id);
        setCorrBrand(String(matched.order.subBrand || 'GZ').toUpperCase());
        setCorrInvoiceTotal(roundMoney2(matched.order.totalAmount || 570));
        setCorrDeliveryBilled(roundMoney2(matched.order.deliveryChargeBilled ?? matched.order.shippingCharge ?? 70));
        setCorrCogsTotal(matched.cogsComputed > 0 ? matched.cogsComputed : 243);
      }
      showToast(
        `Forensic scan completed (${report.scannedLedgerCount} ledger, ${report.scannedOrdersCount} orders read).`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Bounded forensic scan failed.', 'error');
    } finally {
      setForensicRunning(false);
    }
  };

  const toggleReverseId = (id: string) => {
    setSelectedReverseIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handlePreviewDec6Correction = () => {
    if (!forensicReport) return;
    try {
      const extCourier =
        forensicReport.couriers.find((c) => c.id === corrCourierId) ||
        forensicReport.couriers.find((c) => c.deliveryType === 'external_courier');
      const preview = buildDec6CorrectionPreview(
        {
          report: forensicReport,
          entriesToReverseIds: selectedReverseIds,
          dec6OrderId: corrOrderId || null,
          courierId: extCourier?.id || corrCourierId || 'carrybee',
          courierName: extCourier?.name || 'Carrybee',
          settlementDate: corrSettleDate || DEC_6_DATE,
          invoiceTotal: Number(corrInvoiceTotal ?? 570),
          deliveryBilled: Number(corrDeliveryBilled ?? 70),
          courierFeeActual: Number(corrCourierFee ?? 60),
          actualReceived: Number(corrActualReceived ?? 510),
          cogsTotal: Number(corrCogsTotal ?? 243),
          sellingBrand: corrBrand || 'GZ',
          destinationAccountId: corrDestAccountId || 'bkash',
          reason: corrReason,
          reconcileConsoleDrifts: corrReconcileDrift,
        },
        user
      );
      setCorrPreview(preview);
    } catch (err: any) {
      showToast(err?.message || 'Could not generate correction preview.', 'error');
    }
  };

  const handleApplyDec6Correction = async () => {
    if (!corrPreview || corrApplying) return;
    setCorrApplying(true);
    try {
      const res = await applyDec6CorrectionBatch(corrPreview, corrReason, user);
      showToast(
        `Correction applied atomically: ${res.appliedLedgerIds.length} ledger entry(ies) posted, ${res.updatedAccounts} account(s) updated${
          res.deactivatedCashInHand ? ', Cash in Hand deactivated' : ''
        }.`,
        'success'
      );
      setCorrPreview(null);
      await loadData(true);
      await handleRunForensicScan();
    } catch (err: any) {
      showToast(err?.message || 'Correction failed to apply.', 'error');
    } finally {
      setCorrApplying(false);
    }
  };

  const renderAccountIcon = (type: FinAccountType) => {
    if (type === 'bank') return <Landmark size={16} />;
    if (type === 'cash') return <Wallet size={16} />;
    return <Smartphone size={16} />;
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

      {/* Pending Opening Setup Callout */}
      {!loading && !settings.openingConfirmed && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-bold text-amber-900 dark:text-amber-200">
              <ClipboardCheck size={16} />
              <span>Opening Balances Not Yet Confirmed (Target Date: {settings.openingDate})</span>
            </div>
            <p className="text-xs text-amber-800 dark:text-amber-300/90">
              Preview your seeded accounts (City Bank, bKash, Nagad, Rocket, RedotPay), pre-opening expenses/losses, and live inventory before locking them into the ledger.
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={() => onNavigate('fin_opening')}
            leftIcon={<ClipboardCheck size={14} />}
          >
            Open Opening Wizard
          </Button>
        </div>
      )}

      {/* Uninitialized fin_summary/global Callout */}
      {!loading && settings.openingConfirmed && !summaryGlobal && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-bold text-amber-900 dark:text-amber-200">
              <AlertTriangle size={16} className="shrink-0 text-amber-600 dark:text-amber-400" />
              <span>Summary Cache Not Built Yet (Customer Advances Shows ৳0.00 Fallback)</span>
            </div>
            <p className="text-xs text-amber-800 dark:text-amber-300/90">
              Your <span className="font-mono">fin_summary/global</span> document has not been rebuilt yet, so Customer Advances Held (COA 2100, including any linked ৳600.00 Pre-Order advance held in City Bank) displays ৳0.00 and Own Cash reflects the unsplit bank total. Run one bounded rebuild from <span className="font-mono">{settings.openingDate || FINANCE_OPENING_DATE}</span> to today to populate exact split balances.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              variant="primary"
              size="sm"
              isLoading={rebuildRunning}
              onClick={() => {
                setAuditStartDate(settings.openingDate || FINANCE_OPENING_DATE);
                setAuditEndDate(getDhakaIsoDate());
                setIntegrityOpen(true);
                setConfirmScannerModal('rebuild');
              }}
              leftIcon={<RefreshCw size={14} />}
            >
              Rebuild Summary (~{auditMaxDocs} max reads)
            </Button>
          </div>
        </div>
      )}

      {/* Top KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Card padding="sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Company Cash
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {fmt(summary.totalCashAll)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Across {activeAccounts.length} active account{activeAccounts.length === 1 ? '' : 's'}
          </div>
        </Card>

        <Card padding="sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Own Cash (Net of Advances)
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {fmt(summary.totalOwnMoney)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {settings.openingConfirmed && !summaryGlobal
              ? 'Unsplit until Summary Rebuild runs'
              : 'Company owned liquidity'}
          </div>
        </Card>

        <Card padding="sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Customer Advances Held
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-300">
            {fmt(summary.customerAdvanceHeld)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {settings.openingConfirmed && !summaryGlobal ? (
              <span className="text-amber-700 dark:text-amber-300 font-semibold">
                Summary missing — rebuild needed
              </span>
            ) : (
              'Pre-Order advance liability'
            )}
          </div>
        </Card>

        <Card padding="sm">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Wallets Pending to Bank
          </div>
          <div className="mt-1 text-xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-400">
            {fmt(summary.totalPendingToBank)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            MFS wallets awaiting bank sweep
          </div>
        </Card>
      </div>

      {/* Waiting to be moved to City Bank Banner (Zero Extra Reads) */}
      {!loading && cityBank && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-slate-900/85 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="space-y-0.5">
            <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ArrowUpRight size={14} className="text-[#D4AF37]" />
              <span>
                Waiting to be moved to City Bank:{' '}
                <span className="font-mono tabular-nums text-blue-700 dark:text-blue-400">
                  {fmt(summary.totalPendingToBank)}
                </span>
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {pendingSweepWallets.length > 0
                ? 'Click any MFS wallet below to sweep funds into City Bank cleanly without creating income or expense.'
                : 'All MFS collection wallets currently stand at ৳0.00 pending sweep.'}
            </p>
          </div>
          {pendingSweepWallets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {pendingSweepWallets.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => openSweepModal(w)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-blue-200 dark:border-blue-800/80 bg-blue-50/70 dark:bg-blue-950/35 text-xs font-semibold text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors cursor-pointer"
                >
                  <span>{w.name}</span>
                  <span className="font-mono tabular-nums">{fmt(w.currentBalance)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Treasury Accounts
          </h2>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer ml-2">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="rounded border-slate-300 text-[#D4AF37]"
            />
            <span>Show inactive</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={activeAccounts.length < 2}
            onClick={() => openTransferModal()}
            leftIcon={<ArrowLeftRight size={14} />}
          >
            Transfer Between Accounts
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setAddError(null);
              setAddOpen(true);
            }}
            leftIcon={<Plus size={14} />}
          >
            Add Account
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-32 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-slate-900/60 animate-pulse"
            />
          ))}
        </div>
      ) : visibleAccounts.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Landmark size={24} />}
            title="No Treasury Accounts Yet"
            description="Confirm Opening Balances to automatically seed City Bank, bKash, Nagad, Rocket, and RedotPay, or add a custom MFS/bank account."
            action={
              <Button variant="primary" size="sm" onClick={() => onNavigate('fin_opening')}>
                Review Opening Balances
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {/* Primary Main Bank Card: City Bank */}
          {cityBank && (
            <Card
              variant="flat"
              padding="md"
              className="border-[#D4AF37]/50 dark:border-[#D4AF37]/40 bg-linear-to-r from-[#D4AF37]/8 via-white to-white dark:from-[#D4AF37]/10 dark:via-slate-900 dark:to-slate-900"
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-9 h-9 rounded-xl bg-slate-950 text-[#D4AF37] border border-[#D4AF37]/40 flex items-center justify-center">
                      <Landmark size={18} />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white">
                          {cityBank.name}
                        </h3>
                        <Badge variant="gold" size="xs">Main Settlement Bank</Badge>
                        {cityBank.currentBalance < 0 && (
                          <Badge variant="danger" size="xs">Negative / Overdraft</Badge>
                        )}
                        {!cityBank.active && <Badge variant="neutral" size="xs">Inactive</Badge>}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {cityBank.note || 'Primary SAT settlement account'} • Opening {fmt(cityBank.openingBalance)}
                      </p>
                    </div>
                  </div>

                  {/* City Bank Split Breakdown: Own Money vs Customer Advances */}
                  <div className="flex flex-wrap items-center gap-4 pt-1">
                    <div className="px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/80">
                      <span className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                        Own Money:{' '}
                      </span>
                      <span className="text-xs font-mono font-bold tabular-nums text-emerald-900 dark:text-emerald-200">
                        {fmt(summary.cityBankOwnMoney)}
                      </span>
                    </div>
                    <div className="px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80">
                      <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                        Customer Advances:{' '}
                      </span>
                      <span className="text-xs font-mono font-bold tabular-nums text-amber-900 dark:text-amber-200">
                        {fmt(summary.customerAdvanceHeld)}
                      </span>
                      {settings.openingConfirmed && !summaryGlobal && (
                        <span className="ml-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                          (Rebuild needed)
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col sm:items-end justify-between gap-2">
                  <div className="sm:text-right">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Total Bank Balance
                    </div>
                    <div
                      className={`text-2xl font-bold font-mono tabular-nums ${
                        cityBank.currentBalance < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {fmt(cityBank.currentBalance)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={!cityBank.active || activeAccounts.length < 2}
                      onClick={() => openTransferModal(cityBank.id)}
                      leftIcon={<ArrowLeftRight size={12} />}
                    >
                      Transfer
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => openEditModal(cityBank)}
                      leftIcon={<Pencil size={12} />}
                    >
                      Rename
                    </Button>
                  </div>
                </div>
              </div>
            </Card>
          )}

          {/* Collection Wallet & Bank Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {otherAccounts.map((acc) => {
              const isLegacyCash = acc.id === 'cash_in_hand';
              const isNeg = roundMoney2(acc.currentBalance) < 0;
              const pendingToBank =
                acc.role === 'collection_wallet'
                  ? Math.max(0, roundMoney2(acc.currentBalance))
                  : 0;
              return (
                <Card
                  key={acc.id}
                  padding="sm"
                  className={`${!acc.active ? 'opacity-65' : ''} ${
                    isNeg || isLegacyCash
                      ? 'border-rose-300 dark:border-rose-800/80 bg-rose-50/40 dark:bg-rose-950/20'
                      : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-[#E2C255] flex items-center justify-center shrink-0">
                        {renderAccountIcon(acc.type)}
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {acc.name}
                        </h3>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span>{ACCOUNT_TYPE_LABELS[acc.type]}</span>
                          <span>•</span>
                          <span>{ACCOUNT_ROLE_LABELS[acc.role]}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <Badge variant={acc.active ? 'success' : 'neutral'} size="xs">
                        {acc.active ? 'Active' : 'Inactive'}
                      </Badge>
                      {isNeg && (
                        <Badge variant="danger" size="xs">
                          Negative
                        </Badge>
                      )}
                      {isLegacyCash && (
                        <Badge variant="warning" size="xs">
                          Legacy Cash
                        </Badge>
                      )}
                    </div>
                  </div>

                  {isLegacyCash && (
                    <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-rose-100/80 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-[11px] font-semibold text-rose-800 dark:text-rose-200">
                      Legacy non-zero balance. Use Forensic Inspector below to reverse &amp; deactivate to ৳0.00.
                    </div>
                  )}

                  <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-end justify-between gap-2">
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Current Balance
                      </div>
                      <div
                        className={`text-lg font-bold font-mono tabular-nums ${
                          isNeg
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {fmt(acc.currentBalance)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Pending to Bank
                      </div>
                      <div className="text-xs font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                        {fmt(pendingToBank)}
                      </div>
                    </div>
                  </div>

                  {acc.note && (
                    <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {acc.note}
                    </p>
                  )}

                  <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1">
                      {cityBank && cityBank.active && !isLegacyCash && (
                        <Button
                          variant="primary"
                          size="xs"
                          disabled={!acc.active || roundMoney2(acc.currentBalance) <= 0}
                          onClick={() => openSweepModal(acc)}
                          leftIcon={<ArrowUpRight size={12} />}
                        >
                          Sweep to City Bank
                        </Button>
                      )}
                      {!isLegacyCash && (
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={!acc.active || activeAccounts.length < 2}
                          onClick={() => openTransferModal(acc.id)}
                          leftIcon={<ArrowLeftRight size={12} />}
                        >
                          Transfer
                        </Button>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => openEditModal(acc)}
                        leftIcon={<Pencil size={12} />}
                      >
                        Rename
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void handleToggleActive(acc)}
                        title={acc.active ? 'Deactivate account' : 'Reactivate account'}
                        leftIcon={<Power size={12} />}
                      >
                        {acc.active ? 'Disable' : 'Enable'}
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Post-Opening Other Receivables & Opening Dues (Lazy-Loaded on Demand) */}
          {settings.openingConfirmed && (
            <Card padding="sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                    Other Receivables &amp; Opening Dues (Sakibul / Customer / Supplier / Courier)
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Fill in Sakibul or record opening due/payable entries without extra reads until opened.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {receivablesOpen && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => openReceivableModal(null)}
                      leftIcon={<Plus size={12} />}
                    >
                      Add Receivable / Due
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={handleToggleReceivablesPanel}
                  >
                    {receivablesOpen ? 'Hide' : 'View / Update'}
                  </Button>
                </div>
              </div>

              {receivablesOpen && (
                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                  {receivablesLoading ? (
                    <div className="text-xs text-slate-500 py-2">Loading receivables...</div>
                  ) : receivables.length === 0 ? (
                    <div className="text-xs text-slate-500 py-2">No opening receivables recorded.</div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {receivables.map((rec) => {
                        const canReceive =
                          rec.type !== 'supplier_payable_opening' &&
                          rec.amount !== null &&
                          roundMoney2(rec.amount) > 0;
                        return (
                          <div key={rec.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-slate-900 dark:text-white">{rec.personName}</span>
                                <Badge variant="neutral" size="xs">
                                  {rec.type.replace(/_/g, ' ')}
                                </Badge>
                                {rec.status === 'settled' && (
                                  <Badge variant="success" size="xs">Settled</Badge>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {rec.description || '—'}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white mr-1">
                                {rec.amount === null ? 'Not Entered' : fmt(rec.amount)}
                              </span>
                              {canReceive && (
                                <Button
                                  variant="primary"
                                  size="xs"
                                  onClick={() => openReceiveModal(rec)}
                                  leftIcon={<HandCoins size={12} />}
                                >
                                  Received
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => openReceivableModal(rec)}
                                leftIcon={<Pencil size={12} />}
                              >
                                {rec.amount === null ? 'Enter via Ledger' : 'Adjust via Ledger'}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* Transfer Between Accounts Modal */}
      <Modal
        isOpen={transferOpen}
        onClose={() => !transferSubmitting && setTransferOpen(false)}
        title="Transfer Between Accounts"
        subtitle="Posts an immutable double-entry ledger transfer and updates both balances atomically."
        size="md"
      >
        <form onSubmit={handleSubmitTransfer} className="space-y-3">
          {transferError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{transferError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                From Account
              </label>
              <select
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-medium text-slate-900 dark:text-slate-100"
              >
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' — NEGATIVE' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                To Account
              </label>
              <select
                value={toId}
                onChange={(e) => setToId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs font-medium text-slate-900 dark:text-slate-100"
              >
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' — NEGATIVE' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Amount (Bangla or English digits)
              </label>
              <NumberInput
                value={transferAmount}
                onChange={setTransferAmount}
                format={settings.numberFormat}
                min={0}
                ariaLabel="Transfer amount"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Date (Asia/Dhaka)
              </label>
              <input
                type="date"
                value={transferDate}
                onChange={(e) => setTransferDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Note / Settlement Reference
            </label>
            <input
              type="text"
              value={transferNote}
              onChange={(e) => setTransferNote(e.target.value)}
              placeholder="e.g. bKash daily bank settlement"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          {transferWillOverdraft && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
              <div className="font-bold text-rose-800 dark:text-rose-300">
                Overdraft Warning: {transferFromAccount?.name} will become{' '}
                {fmt(transferPredictedAfter || 0)}.
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={transferAllowOverdraft}
                  onChange={(e) => setTransferAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin Overdraft Override (logs audit entry)</span>
              </label>
              {transferAllowOverdraft && (
                <input
                  type="text"
                  value={transferOverdraftReason}
                  onChange={(e) => setTransferOverdraftReason(e.target.value)}
                  placeholder="Mandatory reason for negative balance override..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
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
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              isLoading={transferSubmitting}
              leftIcon={<ArrowLeftRight size={14} />}
            >
              Post Transfer
            </Button>
          </div>
        </form>
      </Modal>

      {/* Add Account Modal */}
      <Modal
        isOpen={addOpen}
        onClose={() => !addSubmitting && setAddOpen(false)}
        title="Add Treasury Account"
        subtitle="Create an additional bank, cash, or MFS wallet owned by Sky Automation Tech."
        size="sm"
      >
        <form onSubmit={handleCreateAccount} className="space-y-3">
          {addError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {addError}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Account Name *
            </label>
            <input
              type="text"
              required
              value={newAccName}
              onChange={(e) => setNewAccName(e.target.value)}
              placeholder="e.g. BRAC Bank or Upay"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Account Type
              </label>
              <select
                value={newAccType}
                onChange={(e) => setNewAccType(e.target.value as FinAccountType)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="bank">Bank</option>
                <option value="cash">Cash</option>
                <option value="mfs">MFS / Wallet</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Role
              </label>
              <select
                value={newAccRole}
                onChange={(e) => setNewAccRole(e.target.value as FinAccountRole)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="collection_wallet">Collection Wallet</option>
                <option value="main_bank">Main Bank</option>
                <option value="cash">Cash Drawer</option>
                <option value="reserve">Reserve</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Initial Balance (Optional)
            </label>
            <NumberInput
              value={newAccOpeningBal}
              onChange={setNewAccOpeningBal}
              format={settings.numberFormat}
              min={0}
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Note
            </label>
            <input
              type="text"
              value={newAccNote}
              onChange={(e) => setNewAccNote(e.target.value)}
              placeholder="Optional description"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={addSubmitting}>
              Create Account
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit / Rename Account Modal */}
      <Modal
        isOpen={Boolean(editTarget)}
        onClose={() => !editSubmitting && setEditTarget(null)}
        title={`Rename / Edit ${editTarget?.name || 'Account'}`}
        subtitle="Accounts cannot be deleted to preserve ledger history."
        size="sm"
      >
        <form onSubmit={handleSaveEdit} className="space-y-3">
          {editError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {editError}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Display Name *
            </label>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Note
            </label>
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={editSubmitting}>
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>

      {/* Sweep to City Bank Modal */}
      <Modal
        isOpen={Boolean(sweepTarget)}
        onClose={() => !sweepSubmitting && setSweepTarget(null)}
        title={`Sweep ${sweepTarget?.name || 'Wallet'} to ${cityBank?.name || 'City Bank'}`}
        subtitle="Moves money into City Bank cleanly without inflating Income or Expense. Any transfer fee posts separately as Expense (COA 5150)."
        size="md"
      >
        {sweepTarget && (
          <form onSubmit={handleConfirmSweep} className="space-y-3">
            {sweepError && (
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 flex items-center gap-2">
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
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Amount to Move to City Bank *
                      </label>
                      <NumberInput
                        value={sweepAmount}
                        onChange={setSweepAmount}
                        format={settings.numberFormat}
                        min={0}
                        ariaLabel="Sweep amount"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        MFS Transfer Charge / Fee (Optional)
                      </label>
                      <NumberInput
                        value={sweepFee}
                        onChange={setSweepFee}
                        format={settings.numberFormat}
                        min={0}
                        ariaLabel="MFS transfer fee"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Date (Asia/Dhaka)
                      </label>
                      <input
                        type="date"
                        value={sweepDate}
                        onChange={(e) => setSweepDate(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Note / Reference
                      </label>
                      <input
                        type="text"
                        value={sweepNote}
                        onChange={(e) => setSweepNote(e.target.value)}
                        placeholder="e.g. Daily bKash settlement"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  {/* Exact Before/After Balance Preview */}
                  <div
                    className={`rounded-xl border p-3 space-y-2 text-xs ${
                      isOverdraft
                        ? 'border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950'
                    }`}
                  >
                    <div className="font-bold text-slate-800 dark:text-slate-100">
                      Exact Before &amp; After Preview
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-300">{sweepTarget.name}</span>
                      <span
                        className={`font-mono font-bold tabular-nums ${
                          isOverdraft ? 'text-rose-700 dark:text-rose-300' : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {fmt(currSrc)} → {fmt(nextSrc)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-300">
                        {cityBank?.name || 'City Bank'}
                      </span>
                      <span className="font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {fmt(currBank)} → {fmt(nextBank)}
                      </span>
                    </div>
                    {fee > 0 && (
                      <div className="text-[11px] text-amber-800 dark:text-amber-300 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                        Fee {fmt(fee)} posts atomically as Expense &ldquo;MFS transfer charge&rdquo; from {sweepTarget.name}.
                      </div>
                    )}
                    {isOverdraft && (
                      <div className="space-y-2 pt-1.5 border-t border-rose-200 dark:border-rose-800">
                        <div className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                          Overdraft Alert: {sweepTarget.name} only has {fmt(currSrc)} available (needed {fmt(totalDeduct)}).
                        </div>
                        <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={sweepAllowOverdraft}
                            onChange={(e) => setSweepAllowOverdraft(e.target.checked)}
                            className="rounded border-rose-400"
                          />
                          <span>Super Admin Overdraft Override (logs audit entry)</span>
                        </label>
                        {sweepAllowOverdraft && (
                          <input
                            type="text"
                            value={sweepOverdraftReason}
                            onChange={(e) => setSweepOverdraftReason(e.target.value)}
                            placeholder="Mandatory reason for negative balance override..."
                            className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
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
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={(isOverdraft && !sweepAllowOverdraft) || !(amt > 0)}
                      isLoading={sweepSubmitting}
                      leftIcon={<ArrowUpRight size={14} />}
                    >
                      Confirm Sweep
                    </Button>
                  </div>
                </>
              );
            })()}
          </form>
        )}
      </Modal>

      {/* Ledger-Backed Add / Adjust Receivable Modal */}
      <Modal
        isOpen={recModalOpen}
        onClose={() => !recSubmitting && setRecModalOpen(false)}
        title={editingRec ? `Adjust ${editingRec.personName} via Ledger` : 'Add Receivable / Opening Due via Ledger'}
        subtitle="Posts an immutable double-entry adjustment voucher (direct balance edits without ledger entries are disabled)."
        size="sm"
      >
        <form onSubmit={handleSaveReceivable} className="space-y-3">
          {recError && (
            <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
              {recError}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Type
            </label>
            <select
              value={recType}
              disabled={Boolean(editingRec)}
              onChange={(e) => setRecType(e.target.value as FinReceivableType)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 disabled:opacity-60"
            >
              <option value="other_receivable">Other Receivable</option>
              <option value="customer_due_opening">Customer Due Opening</option>
              <option value="supplier_payable_opening">Supplier Payable Opening</option>
              <option value="courier_receivable_opening">Courier Receivable Opening</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Party / Person Name *
            </label>
            <input
              type="text"
              required
              value={recPerson}
              onChange={(e) => setRecPerson(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                New Total Amount *
              </label>
              <NumberInput
                value={recAmount}
                onChange={setRecAmount}
                min={0}
                format={settings.numberFormat}
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Date (Asia/Dhaka)
              </label>
              <input
                type="date"
                value={recDate}
                onChange={(e) => setRecDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Counter Account (Equity or Cash Paid Out)
            </label>
            <select
              value={recFundingId}
              onChange={(e) => setRecFundingId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="opening_adjustment">Opening / Non-Cash Adjustment (COA 3900)</option>
              {activeAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' — NEGATIVE' : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Description / Note
            </label>
            <input
              type="text"
              value={recDesc}
              onChange={(e) => setRecDesc(e.target.value)}
              placeholder="Reason or reference"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          {editingRec && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2.5 text-[11px] flex items-center justify-between">
              <span className="text-slate-500">Ledger Delta:</span>
              <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                {editingRec.amount === null ? 'Not Entered (৳0)' : fmt(editingRec.amount)} → {fmt(roundMoney2(recAmount ?? 0))}
              </span>
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="ghost" size="sm" onClick={() => setRecModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" isLoading={recSubmitting}>
              Post Adjustment
            </Button>
          </div>
        </form>
      </Modal>

      {/* Record Receivable Payment Received Modal */}
      <Modal
        isOpen={Boolean(receiveTarget)}
        onClose={() => !receiveSubmitting && setReceiveTarget(null)}
        title={`Record Received from ${receiveTarget?.personName || ''}`}
        subtitle="Increases the chosen Cash/Bank account and reduces this receivable atomically via ledger."
        size="sm"
      >
        {receiveTarget && (
          <form onSubmit={handleConfirmReceive} className="space-y-3">
            {receiveError && (
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
                {receiveError}
              </div>
            )}

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs flex items-center justify-between">
              <span className="text-slate-600 dark:text-slate-300">Remaining Receivable</span>
              <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                {fmt(roundMoney2(receiveTarget.amount ?? 0))}
              </span>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Deposit Into Account *
              </label>
              <select
                value={receiveAccountId}
                onChange={(e) => setReceiveAccountId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
              >
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({fmt(acc.currentBalance)}){acc.currentBalance < 0 ? ' — NEGATIVE' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Received Amount *
                </label>
                <NumberInput
                  value={receiveAmount}
                  onChange={setReceiveAmount}
                  min={0}
                  format={settings.numberFormat}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                  Date (Asia/Dhaka)
                </label>
                <input
                  type="date"
                  value={receiveDate}
                  onChange={(e) => setReceiveDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                Note
              </label>
              <input
                type="text"
                value={receiveNote}
                onChange={(e) => setReceiveNote(e.target.value)}
                placeholder="Optional collection reference"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <Button type="button" variant="ghost" size="sm" onClick={() => setReceiveTarget(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isLoading={receiveSubmitting}
                leftIcon={<HandCoins size={14} />}
              >
                Confirm Received
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Manual Bounded Integrity Audit & Summary Rebuild Panel (Default OFF, Zero Reads on Open) */}
      <Card padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert size={15} className="text-[#D4AF37] shrink-0" />
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                Ledger Balance Integrity Audit &amp; Summary Rebuild (Manual)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Recompute balances from fin_ledger or rebuild fin_summary rollups on demand. Bounded by date range &amp; doc cap.
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setIntegrityOpen((o) => !o)}
            rightIcon={integrityOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          >
            {integrityOpen ? 'Hide Tools' : 'Open Manual Tools'}
          </Button>
        </div>

        {integrityOpen && (
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Start Date
                </label>
                <input
                  type="date"
                  value={auditStartDate}
                  onChange={(e) => setAuditStartDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  End Date
                </label>
                <input
                  type="date"
                  value={auditEndDate}
                  onChange={(e) => setAuditEndDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Max Ledger Docs
                </label>
                <select
                  value={auditMaxDocs}
                  onChange={(e) => setAuditMaxDocs(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                >
                  <option value={100}>100 docs max</option>
                  <option value={200}>200 docs max</option>
                  <option value={350}>350 docs max</option>
                  <option value={500}>500 docs max (Hard Cap)</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  variant="secondary"
                  size="xs"
                  isLoading={auditRunning}
                  onClick={() => setConfirmScannerModal('integrity')}
                  leftIcon={<ClipboardCheck size={12} />}
                >
                  Run Integrity Audit
                </Button>

                <Button
                  variant="primary"
                  size="xs"
                  isLoading={rebuildRunning}
                  onClick={() => setConfirmScannerModal('rebuild')}
                  leftIcon={<RefreshCw size={12} />}
                >
                  Rebuild Summaries
                </Button>
              </div>
            </div>

            {!summaryGlobal && settings.openingConfirmed && (
              <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300">
                <code>fin_summary/global</code> is not initialized yet. After your daily quota resets, enable Summary Rebuild above and rebuild from{' '}
                <span className="font-mono">{settings.openingDate || FINANCE_OPENING_DATE}</span> to today to populate instant cached totals.
              </div>
            )}

            {integrityReport && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-slate-900 dark:text-white">
                    Integrity Audit Result ({integrityReport.startDate} .. {integrityReport.endDate})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant="neutral" size="xs">
                      Scanned: {integrityReport.scannedEntries} docs
                    </Badge>
                    <Badge variant={integrityReport.unbalancedEntriesCount > 0 ? 'danger' : 'success'} size="xs">
                      Unbalanced: {integrityReport.unbalancedEntriesCount}
                    </Badge>
                    {integrityReport.truncated && (
                      <Badge variant="warning" size="xs">
                        Truncated at doc cap
                      </Badge>
                    )}
                  </div>
                </div>

                {integrityReport.fullRangeFromOpening && (() => {
                  const hasAccountDrift = integrityReport.accountChecks.some((a) => a.hasDrift);
                  const hasSummaryDrift =
                    !integrityReport.truncated &&
                    (Math.abs(integrityReport.computedCoa.coa1300Balance - integrityReport.storedGlobalSummary.coa1300Balance) >= 0.01 ||
                      Math.abs(integrityReport.computedCoa.coa2100Balance - integrityReport.storedGlobalSummary.coa2100Balance) >= 0.01 ||
                      Math.abs(integrityReport.computedCoa.coa2150Balance - integrityReport.storedGlobalSummary.coa2150Balance) >= 0.01 ||
                      Math.abs(integrityReport.computedCoa.coa2300Balance - integrityReport.storedGlobalSummary.coa2300Balance) >= 0.01);

                  return (
                    <>
                      {(hasAccountDrift || hasSummaryDrift) && (
                        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-300 dark:border-rose-800 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-start gap-2 text-rose-800 dark:text-rose-200">
                            <AlertTriangle size={16} className="shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                            <div>
                              <div className="font-bold">
                                Balance Drift Detected Between Stored Accounts/Summary and Immutable Ledger
                              </div>
                              <div className="text-[11px]">
                                Stored Firebase balances no longer match <span className="font-mono">fin_ledger</span> truth (likely from an earlier Firebase Console hand-edit). Preview and apply Recompute from Ledger to align atomically.
                              </div>
                            </div>
                          </div>
                          {!integrityReport.truncated && (
                            <Button
                              variant="danger"
                              size="xs"
                              onClick={handleOpenRecomputePreview}
                              leftIcon={<RotateCcw size={12} />}
                            >
                              Recompute from Ledger
                            </Button>
                          )}
                        </div>
                      )}

                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-[11px] border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                              <th className="py-1.5 px-2">Account</th>
                              <th className="py-1.5 px-2 text-right">Ledger Computed</th>
                              <th className="py-1.5 px-2 text-right">Stored Balance</th>
                              <th className="py-1.5 px-2 text-right">Drift</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                            {integrityReport.accountChecks.map((ac) => (
                              <tr key={ac.accountId}>
                                <td className="py-1.5 px-2 font-sans font-semibold text-slate-800 dark:text-slate-200">
                                  {ac.accountName}
                                </td>
                                <td className="py-1.5 px-2 text-right">{fmt(ac.ledgerComputedBalance)}</td>
                                <td className="py-1.5 px-2 text-right">{fmt(ac.storedCurrentBalance)}</td>
                                <td
                                  className={`py-1.5 px-2 text-right font-bold ${
                                    ac.hasDrift ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600'
                                  }`}
                                >
                                  {fmt(ac.drift)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Bounded Forensic Inspector & Dec 6 Correction Panel (Zero Reads on Open) */}
      <Card padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Search size={15} className="text-[#D4AF37] shrink-0" />
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                Forensic Inspector &amp; Dec 6 Correction (Read-Only Bounded Scan)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Inspect Cash in Hand -৳70, City Bank -৳1,160 outflows, Console drift, &amp; Dec 6 GadgetZu ৳570 COD settlement. Zero reads until clicked.
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setForensicOpen((o) => !o)}
            rightIcon={forensicOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          >
            {forensicOpen ? 'Hide Inspector' : 'Open Forensic Inspector'}
          </Button>
        </div>

        {forensicOpen && (
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Ledger Scan From
                </label>
                <input
                  type="date"
                  value={forensicFromDate}
                  onChange={(e) => setForensicFromDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Target Order Date
                </label>
                <input
                  type="date"
                  value={forensicOrderDate}
                  onChange={(e) => setForensicOrderDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={forensicRunning}
                  onClick={() => setConfirmScannerModal('forensics')}
                  leftIcon={<Search size={13} />}
                >
                  Scan Since {forensicFromDate} (~{ESTIMATED_FORENSIC_READS} docs max)
                </Button>
              </div>
            </div>

            {forensicReport && (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="neutral" size="xs">
                    Ledger scanned: {forensicReport.scannedLedgerCount}
                  </Badge>
                  <Badge variant="neutral" size="xs">
                    Dec 6 orders scanned: {forensicReport.scannedOrdersCount}
                  </Badge>
                  <Badge variant="info" size="xs">
                    Approx reads: ~{forensicReport.estimatedReadsUsed}
                  </Badge>
                </div>

                {/* 1. Console vs Ledger Drift */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2 bg-slate-50/70 dark:bg-slate-950/60">
                  <div className="font-bold text-slate-900 dark:text-white">
                    1. Account Ledger Truth vs Stored Firebase Balance
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                          <th className="py-1.5 px-2">Account</th>
                          <th className="py-1.5 px-2 text-right">Opening</th>
                          <th className="py-1.5 px-2 text-right">Ledger Net</th>
                          <th className="py-1.5 px-2 text-right">Stored Balance</th>
                          <th className="py-1.5 px-2 text-right">Console Drift</th>
                          <th className="py-1.5 px-2 text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                        {forensicReport.accountDrifts.map((d) => (
                          <tr key={d.accountId}>
                            <td className="py-1.5 px-2 font-sans font-semibold text-slate-800 dark:text-slate-200">
                              {d.accountName}
                            </td>
                            <td className="py-1.5 px-2 text-right">{fmt(d.openingBalance)}</td>
                            <td className="py-1.5 px-2 text-right">{fmt(d.ledgerComputedBalance)}</td>
                            <td
                              className={`py-1.5 px-2 text-right font-bold ${
                                d.storedCurrentBalance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                              }`}
                            >
                              {fmt(d.storedCurrentBalance)}
                            </td>
                            <td
                              className={`py-1.5 px-2 text-right font-bold ${
                                d.hasDrift ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600'
                              }`}
                            >
                              {fmt(d.drift)}
                            </td>
                            <td className="py-1.5 px-2 text-right font-sans">
                              {d.isNegative ? (
                                <Badge variant="danger" size="xs">Negative</Badge>
                              ) : d.hasDrift ? (
                                <Badge variant="warning" size="xs">Console Drift</Badge>
                              ) : (
                                <Badge variant="success" size="xs">Matched</Badge>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* 2. Cash in Hand Entries (-70) */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                  <div className="font-bold text-slate-900 dark:text-white">
                    2. Active Cash in Hand Entries ({forensicReport.cashInHandActiveEntries.length})
                  </div>
                  {forensicReport.cashInHandActiveEntries.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No unreversed Cash in Hand ledger entries since {forensicReport.fromDate}.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {forensicReport.cashInHandActiveEntries.map((r) => (
                        <label
                          key={r.entry.id}
                          className="flex items-start justify-between gap-2 p-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 cursor-pointer"
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={selectedReverseIds.includes(r.entry.id)}
                              onChange={() => toggleReverseId(r.entry.id)}
                              className="mt-0.5 rounded border-slate-300"
                            />
                            <div>
                              <div className="font-semibold text-slate-900 dark:text-white">
                                {r.entry.description}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {r.entry.date} · {r.entry.type} · {r.entry.id}
                              </div>
                            </div>
                          </div>
                          <span className="font-mono font-bold text-rose-600 dark:text-rose-400 shrink-0">
                            {formatBDTAmount(r.cashInHandDelta, settings.numberFormat, { showPlus: true })}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                {/* 3. City Bank Outflows (-1,160 mystery explanation) */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-900 dark:text-white">
                      3. City Bank Outflows Since {forensicReport.fromDate} (Total:{' '}
                      <span className="font-mono text-rose-600 dark:text-rose-400">
                        {fmt(forensicReport.cityBankTotalOutflowsSinceFromDate)}
                      </span>
                      )
                    </div>
                    {forensicReport.suggested1160OutflowIds.length > 0 && (
                      <Badge variant="warning" size="xs">
                        Matched ৳1,160 combination pre-checked
                      </Badge>
                    )}
                  </div>
                  {forensicReport.cityBankOutflows.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No unreversed City Bank outflows found.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {forensicReport.cityBankOutflows.map((r) => (
                        <label
                          key={r.entry.id}
                          className="flex items-start justify-between gap-2 p-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 cursor-pointer"
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={selectedReverseIds.includes(r.entry.id)}
                              onChange={() => toggleReverseId(r.entry.id)}
                              className="mt-0.5 rounded border-slate-300"
                            />
                            <div>
                              <div className="font-semibold text-slate-900 dark:text-white">
                                {r.entry.description}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {r.entry.date} · {r.entry.category} · {r.entry.id}
                              </div>
                            </div>
                          </div>
                          <span className="font-mono font-bold text-rose-600 dark:text-rose-400 shrink-0">
                            {formatBDTAmount(r.cityBankDelta, settings.numberFormat)}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                {/* 4. Dec 6 GadgetZu 570 -> 510 bKash Correction Builder */}
                <div className="rounded-xl border border-[#D4AF37]/50 bg-amber-50/35 dark:bg-[#D4AF37]/5 p-3 space-y-3">
                  <div className="font-bold text-slate-900 dark:text-white">
                    4. 2026-12-06 GadgetZu COD Correction Parameters
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <div className="lg:col-span-2">
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        2026-12-06 Order
                      </label>
                      <select
                        value={corrOrderId}
                        onChange={(e) => setCorrOrderId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Standalone 2026-12-06 GadgetZu ৳570 Voucher</option>
                        {forensicReport.dec6Orders.map((m) => (
                          <option key={m.order.id} value={m.order.id}>
                            #{m.order.id.slice(0, 8)} · {m.order.customerName} · {m.order.subBrand} · ৳{m.order.totalAmount}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        External Courier
                      </label>
                      <select
                        value={corrCourierId}
                        onChange={(e) => setCorrCourierId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                      >
                        {forensicReport.couriers
                          .filter((c) => c.deliveryType === 'external_courier')
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        Settlement Wallet
                      </label>
                      <select
                        value={corrDestAccountId}
                        onChange={(e) => setCorrDestAccountId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                      >
                        {activeAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({fmt(a.currentBalance)})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        Settlement Date
                      </label>
                      <input
                        type="date"
                        value={corrSettleDate}
                        onChange={(e) => setCorrSettleDate(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        Invoice Total
                      </label>
                      <NumberInput value={corrInvoiceTotal} onChange={setCorrInvoiceTotal} format={settings.numberFormat} />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        Del Billed
                      </label>
                      <NumberInput value={corrDeliveryBilled} onChange={setCorrDeliveryBilled} format={settings.numberFormat} />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        Actual Fee
                      </label>
                      <NumberInput value={corrCourierFee} onChange={setCorrCourierFee} format={settings.numberFormat} />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        bKash Received
                      </label>
                      <NumberInput value={corrActualReceived} onChange={setCorrActualReceived} format={settings.numberFormat} />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                        COGS
                      </label>
                      <NumberInput value={corrCogsTotal} onChange={setCorrCogsTotal} format={settings.numberFormat} />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={corrReconcileDrift}
                        onChange={(e) => setCorrReconcileDrift(e.target.checked)}
                        className="rounded border-slate-400"
                      />
                      <span>Reconcile Console hand-edit drift (align stored balances to exact ledger truth)</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={corrReason}
                      onChange={(e) => setCorrReason(e.target.value)}
                      placeholder="Mandatory correction audit reason..."
                      className="flex-1 min-w-[220px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handlePreviewDec6Correction}
                      leftIcon={<ClipboardCheck size={13} />}
                    >
                      Preview Correction
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Recompute Balances from Ledger Preview Modal */}
      <Modal
        isOpen={Boolean(recomputePreview)}
        onClose={() => !recomputeApplying && setRecomputePreview(null)}
        title="Confirm Recompute from Ledger"
        subtitle="Restores fin_accounts and fin_summary to match immutable fin_ledger truth in one atomic batch."
        size="md"
      >
        {recomputePreview && (
          <div className="space-y-3 text-xs">
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-left text-[11px] border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500">
                  <tr>
                    <th className="py-1.5 px-2.5">Account</th>
                    <th className="py-1.5 px-2.5 text-right">Stored Before</th>
                    <th className="py-1.5 px-2.5 text-right">Ledger After</th>
                    <th className="py-1.5 px-2.5 text-right">Change</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                  {recomputePreview.accountChanges.map((c) => (
                    <tr key={c.accountId}>
                      <td className="py-1.5 px-2.5 font-sans font-semibold text-slate-900 dark:text-white">
                        {c.accountName} {c.willDeactivateCash ? '(Deactivates)' : ''}
                      </td>
                      <td className="py-1.5 px-2.5 text-right">{fmt(c.beforeStored)}</td>
                      <td className="py-1.5 px-2.5 text-right font-bold">{fmt(c.ledgerComputed)}</td>
                      <td className="py-1.5 px-2.5 text-right">{fmt(c.drift)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Mandatory Audit Reason
              </label>
              <input
                type="text"
                value={recomputeReason}
                onChange={(e) => setRecomputeReason(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              />
            </div>

            <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <Button variant="ghost" size="sm" onClick={() => setRecomputePreview(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                isLoading={recomputeApplying}
                onClick={() => void handleApplyRecomputeBalances()}
              >
                Confirm Recompute Atomically
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Dec 6 Correction Preview & Confirm Modal */}
      <Modal
        isOpen={Boolean(corrPreview)}
        onClose={() => !corrApplying && setCorrPreview(null)}
        title="Preview Atomic Finance Correction"
        subtitle="Append-only reversals + new entries + fin_summary update + 1 audit entry in ONE transaction."
        size="lg"
      >
        {corrPreview && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] uppercase text-emerald-700 dark:text-emerald-300">Sales Revenue</div>
                <div className="font-mono font-bold text-sm">{fmt(corrPreview.summaryHighlights.salesRevenuePosted)}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] uppercase text-slate-500">COGS</div>
                <div className="font-mono font-bold text-sm">{fmt(corrPreview.summaryHighlights.cogsPosted)}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800">
                <div className="text-[10px] uppercase text-amber-700 dark:text-amber-300">Delivery Margin</div>
                <div className="font-mono font-bold text-sm">{formatBDTAmount(corrPreview.summaryHighlights.deliveryMarginPosted, settings.numberFormat, { showPlus: true })}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800">
                <div className="text-[10px] uppercase text-blue-700 dark:text-blue-300">{corrPreview.destinationAccountName} Net</div>
                <div className="font-mono font-bold text-sm">{formatBDTAmount(corrPreview.summaryHighlights.bkashNetChange, settings.numberFormat, { showPlus: true })}</div>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-left text-[11px] border-collapse">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500">
                  <tr>
                    <th className="py-1.5 px-2.5">Account</th>
                    <th className="py-1.5 px-2.5 text-right">Before Stored</th>
                    <th className="py-1.5 px-2.5 text-right">Console Drift Fix</th>
                    <th className="py-1.5 px-2.5 text-right">Ledger Change</th>
                    <th className="py-1.5 px-2.5 text-right">After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                  {corrPreview.accountDiffs.map((d) => (
                    <tr key={d.accountId}>
                      <td className="py-1.5 px-2.5 font-sans font-semibold text-slate-900 dark:text-white">
                        {d.accountName}{' '}
                        {d.willDeactivateCash && (
                          <Badge variant="warning" size="xs">Deactivates</Badge>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 text-right">{fmt(d.beforeStored)}</td>
                      <td className="py-1.5 px-2.5 text-right">{fmt(d.consoleDriftFixed)}</td>
                      <td className="py-1.5 px-2.5 text-right">{fmt(d.correctionDelta)}</td>
                      <td className="py-1.5 px-2.5 text-right font-bold">{fmt(d.afterBalance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-1.5 max-h-48 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 bg-slate-50/70 dark:bg-slate-950/60">
              <div className="font-bold text-slate-900 dark:text-white">
                Ledger Entries to Append ({corrPreview.reversalEntries.length} reversals + {corrPreview.newEntries.length} corrected entries)
              </div>
              {[...corrPreview.reversalEntries, ...corrPreview.newEntries].map((e) => (
                <div key={e.id} className="flex items-center justify-between gap-2 text-[11px] font-mono">
                  <span className="truncate font-sans text-slate-700 dark:text-slate-300">
                    [{e.type}] {e.description}
                  </span>
                  <span className="font-bold shrink-0">{fmt(e.amount)}</span>
                </div>
              ))}
            </div>

            <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <Button variant="ghost" size="sm" onClick={() => setCorrPreview(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                isLoading={corrApplying}
                onClick={() => void handleApplyDec6Correction()}
              >
                Confirm &amp; Apply Correction Atomically
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Confirmation Modal Before Running Bounded Scan */}
      <Modal
        isOpen={Boolean(confirmScannerModal)}
        onClose={() => setConfirmScannerModal(null)}
        title={
          confirmScannerModal === 'rebuild'
            ? 'Confirm Bounded Summary Rebuild'
            : confirmScannerModal === 'forensics'
            ? 'Confirm Read-Only Forensic Scan'
            : 'Confirm Bounded Integrity Audit'
        }
        subtitle="Explicit read-budget confirmation to protect Firestore daily quota."
        size="sm"
      >
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200">
            {confirmScannerModal === 'forensics' ? (
              <>
                This bounded read-only scan will read up to <strong>~{ESTIMATED_FORENSIC_READS}</strong> documents (250 <span className="font-mono">fin_ledger</span> since <span className="font-mono">{forensicFromDate}</span> + 30 <span className="font-mono">orders</span> for <span className="font-mono">{forensicOrderDate}</span> + accounts/couriers/settings). Zero writes. Continue?
              </>
            ) : (
              <>
                This bounded scan will read up to <strong>{auditMaxDocs}</strong> documents from{' '}
                <span className="font-mono">fin_ledger</span> for{' '}
                <span className="font-mono">{auditStartDate}</span> to{' '}
                <span className="font-mono">{auditEndDate}</span>
                {confirmScannerModal === 'rebuild'
                  ? ' and rebuild fin_summary/global + daily summary rollups in one atomic batch.'
                  : '.'}{' '}
                Continue?
              </>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setConfirmScannerModal(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={auditRunning || rebuildRunning || forensicRunning}
              onClick={() =>
                void (confirmScannerModal === 'rebuild'
                  ? handleRunSummaryRebuild()
                  : confirmScannerModal === 'forensics'
                  ? handleRunForensicScan()
                  : handleRunIntegrityAudit())
              }
            >
              {confirmScannerModal === 'forensics'
                ? `Continue (~${ESTIMATED_FORENSIC_READS} max reads)`
                : `Continue (${auditMaxDocs} max reads)`}
            </Button>
          </div>
        </div>
      </Modal>

      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 px-1">
        <ShieldCheck size={13} className="text-[#D4AF37] shrink-0" />
        <span>
          One-shot cached view (zero background listeners). Account balances update only inside atomic double-entry ledger transactions.
        </span>
      </div>
    </div>
  );
};

export default FinanceAccountsView;
