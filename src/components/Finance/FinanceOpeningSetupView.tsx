import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Landmark,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { FinAccount, FinCategory, FinSettings } from '../../types';
import {
  checkExistingHistoricalLedgerIds,
  confirmOpeningBalancesBatch,
  evaluateOpeningSetupPresetGuard,
  getDefaultFinSettings,
  getFinAccounts,
  getFinCategories,
  getFinSettings,
  isFinSuperAdminUser,
  postHistoricalExpensesBatch,
  toHistoricalLedgerId,
  type HistoricalExpenseBatchResult,
  type HistoricalExpenseInput,
} from '../../finance/finDb';
import { EXPENSE_CATEGORIES_DEFAULT } from '../../finance/categories';
import { formatBDTAmount, roundMoney2 } from '../../finance/format';
import {
  createOpeningSetupPresetPayload,
  HISTORICAL_EXPENSE_APPROX_NOTE,
  HISTORICAL_EXPENSE_DEFAULT_DATE,
  HISTORICAL_EXPENSE_DEFAULT_OWNER,
  HISTORICAL_EXPENSE_PRESETS,
  OPENING_SETUP_CITY_BANK_BALANCE,
  OPENING_SETUP_DATE,
} from '../../finance/openingDefaults';
import type { FinanceTabCommonProps } from '../../finance/tabRegistry';
import { Badge, Button, Card, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar } from './FinanceHeaderBar';

interface EditableHistoricalRow extends HistoricalExpenseInput {
  selected: boolean;
}

function buildInitialHistoricalRows(): EditableHistoricalRow[] {
  return HISTORICAL_EXPENSE_PRESETS.map((item) => ({
    ...item,
    selected: true,
  }));
}

export const FinanceOpeningSetupView: React.FC<FinanceTabCommonProps> = ({
  user,
  onNavigate,
}) => {
  const { showToast } = useToast();
  const isSuperAdmin = isFinSuperAdminUser(user);

  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings());
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [expenseCategories, setExpenseCategories] = useState<FinCategory[]>(
    EXPENSE_CATEGORIES_DEFAULT
  );
  const [existingHistoricalIds, setExistingHistoricalIds] = useState<Set<string>>(
    () => new Set()
  );

  // Section (ক): Opening balance confirmation state
  const [openingConfirmOpen, setOpeningConfirmOpen] = useState(false);
  const [openingSubmitting, setOpeningSubmitting] = useState(false);
  const [openingError, setOpeningError] = useState<string | null>(null);
  const [openingSuccessMsg, setOpeningSuccessMsg] = useState<string | null>(null);

  // Section (খ): Historical expenses state
  const [rows, setRows] = useState<EditableHistoricalRow[]>(() =>
    buildInitialHistoricalRows()
  );
  const [histConfirmOpen, setHistConfirmOpen] = useState(false);
  const [histSubmitting, setHistSubmitting] = useState(false);
  const [histError, setHistError] = useState<string | null>(null);
  const [lastBatchResult, setLastBatchResult] =
    useState<HistoricalExpenseBatchResult | null>(null);

  const loadData = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const [finSet, accs, cats, existingIds] = await Promise.all([
        getFinSettings({ forceRefresh }),
        getFinAccounts({ forceRefresh }),
        getFinCategories({ forceRefresh }).catch(() => EXPENSE_CATEGORIES_DEFAULT),
        checkExistingHistoricalLedgerIds(
          HISTORICAL_EXPENSE_PRESETS.map((p) => p.idempotencyKey)
        ).catch(() => []),
      ]);
      setSettings(finSet);
      setAccounts(accs);
      const expOnly = cats.filter((c) => c.group === 'expense' && c.active);
      setExpenseCategories(expOnly.length > 0 ? expOnly : EXPENSE_CATEGORIES_DEFAULT);
      setExistingHistoricalIds(new Set(existingIds));
    } catch (err: any) {
      showToast(err?.message || 'Opening Setup তথ্য লোড করতে সমস্যা হয়েছে।', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (isSuperAdmin) {
      loadData(false);
    } else {
      setLoading(false);
    }
  }, [isSuperAdmin, loadData]);

  const fmt = useCallback(
    (amount: number) => formatBDTAmount(amount, settings.numberFormat),
    [settings.numberFormat]
  );

  const openingGuard = useMemo(
    () =>
      evaluateOpeningSetupPresetGuard({
        settings,
        accounts,
        user,
      }),
    [settings, accounts, user]
  );

  const openingPresetPayload = useMemo(() => createOpeningSetupPresetPayload(), []);

  const totalHistoricalAmount = useMemo(
    () =>
      roundMoney2(
        rows.reduce((sum, r) => sum + Math.max(0, Number(r.amount) || 0), 0)
      ),
    [rows]
  );

  const selectedRows = useMemo(
    () => rows.filter((r) => r.selected),
    [rows]
  );

  const selectedTotal = useMemo(
    () =>
      roundMoney2(
        selectedRows.reduce((sum, r) => sum + Math.max(0, Number(r.amount) || 0), 0)
      ),
    [selectedRows]
  );

  const allAlreadyPosted = useMemo(() => {
    if (rows.length === 0) return false;
    return rows.every((r) => {
      try {
        return existingHistoricalIds.has(toHistoricalLedgerId(r.idempotencyKey));
      } catch {
        return false;
      }
    });
  }, [rows, existingHistoricalIds]);

  const handleRowChange = (
    idx: number,
    patch: Partial<EditableHistoricalRow>
  ) => {
    setRows((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, ...patch } : row))
    );
  };

  const handleCategoryChange = (idx: number, categoryName: string) => {
    const matched = expenseCategories.find((c) => c.name === categoryName);
    handleRowChange(idx, {
      categoryName,
      coaCode: matched?.coaCode || '5900',
    });
  };

  const handleResetPresets = () => {
    setRows(buildInitialHistoricalRows());
    setHistError(null);
  };

  const handleConfirmOpeningPreset = async () => {
    if (!openingGuard.canConfirm || openingSubmitting) return;
    setOpeningSubmitting(true);
    setOpeningError(null);
    setOpeningSuccessMsg(null);
    try {
      await confirmOpeningBalancesBatch({
        payload: openingPresetPayload,
        linkedPreOrderPayment: null,
        user,
      });
      setOpeningConfirmOpen(false);
      setOpeningSuccessMsg(
        `Opening Balance সফলভাবে বসানো হয়েছে: City Bank = ৳${OPENING_SETUP_CITY_BANK_BALANCE.toFixed(2)}, তারিখ ${OPENING_SETUP_DATE} (বাকি সব অ্যাকাউন্ট ৳0.00)।`
      );
      showToast('Opening Balance নিশ্চিত ও লক হয়েছে।', 'success');
      await loadData(true);
    } catch (err: any) {
      setOpeningError(err?.message || 'Opening Balance বসাতে সমস্যা হয়েছে।');
      showToast(err?.message || 'Opening Balance বসাতে সমস্যা হয়েছে।', 'error');
    } finally {
      setOpeningSubmitting(false);
    }
  };

  const handleConfirmHistoricalBatch = async () => {
    if (histSubmitting) return;
    if (selectedRows.length === 0) {
      setHistError('কমপক্ষে একটি Historical খরচ নির্বাচন করুন।');
      return;
    }
    setHistSubmitting(true);
    setHistError(null);
    try {
      const result = await postHistoricalExpensesBatch(
        {
          rows: selectedRows.map((r) => ({
            idempotencyKey: r.idempotencyKey,
            title: r.title.trim(),
            amount: roundMoney2(Number(r.amount) || 0),
            date: r.date.trim(),
            categoryName: r.categoryName.trim() || 'Other',
            coaCode: r.coaCode || '5900',
            owner: r.owner || HISTORICAL_EXPENSE_DEFAULT_OWNER,
            note: r.note || HISTORICAL_EXPENSE_APPROX_NOTE,
          })),
        },
        user
      );
      setLastBatchResult(result);
      setHistConfirmOpen(false);
      const postedCount = result.postedEntries.length;
      const skippedCount = result.skippedIds.length;
      if (postedCount > 0) {
        showToast(
          `${postedCount}টি Historical খরচ বসানো হয়েছে (মোট ৳${result.totalPostedAmount.toFixed(2)})${skippedCount > 0 ? `, ${skippedCount}টি ডুপ্লিকেট বাদ দেওয়া হয়েছে` : ''}।`,
          'success'
        );
      } else {
        showToast(
          `কোনো নতুন এন্ট্রি লেখা হয়নি — ${skippedCount}টি খরচ আগেই বসানো আছে (idempotent)।`,
          'info'
        );
      }
      await loadData(true);
    } catch (err: any) {
      setHistError(err?.message || 'Historical খরচ বসাতে সমস্যা হয়েছে।');
      showToast(err?.message || 'Historical খরচ বসাতে সমস্যা হয়েছে।', 'error');
    } finally {
      setHistSubmitting(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <div className="space-y-4">
        <FinanceHeaderBar
          activeTab="fin_opening_setup"
          onNavigate={onNavigate}
          settings={settings}
          numberFormat={settings.numberFormat}
        />
        <Card className="p-8 text-center">
          <Lock className="mx-auto text-rose-500 mb-3" size={28} />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Super Admin Only
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            শুধুমাত্র Super Admin এই Opening Setup স্ক্রিনটি দেখতে ও ব্যবহার করতে পারবেন।
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <FinanceHeaderBar
        activeTab="fin_opening_setup"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => loadData(true)}
        numberFormat={settings.numberFormat}
      />

      {/* Intro Banner */}
      <Card className="p-4 border-amber-200/80 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" size={18} />
            <div className="space-y-0.5 text-xs">
              <div className="font-bold text-slate-900 dark:text-white">
                Super Admin Opening Setup (Idempotent &amp; Audit-Safe)
              </div>
              <p className="text-slate-600 dark:text-slate-300">
                ক) প্রথমে City Bank Opening Balance (<strong>৳4,091.77</strong>, তারিখ{' '}
                <strong>{OPENING_SETUP_DATE}</strong>) কনফার্ম করুন। খ) তারপর ৯টি ঐতিহাসিক খরচ{' '}
                (মোট <strong>৳9,839.00</strong>, তারিখ <strong>{HISTORICAL_EXPENSE_DEFAULT_DATE}</strong>) বসান —
                এগুলোর <code className="font-mono text-[11px]">affectsBalance: false</code>, তাই কোনো অ্যাকাউন্টের ব্যালেন্স বদলাবে না।
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => loadData(true)}
            disabled={loading}
            leftIcon={<RefreshCw size={13} className={loading ? 'animate-spin' : ''} />}
          >
            স্ট্যাটাস রিফ্রেশ
          </Button>
        </div>
      </Card>

      {/* Section (ক): Opening Balance Preset */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/50">
          <div className="flex items-center gap-2">
            <Landmark size={16} className="text-amber-600 dark:text-amber-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              ক) Opening Balance প্রিসেট
            </h2>
            <Badge variant={settings.openingConfirmed ? 'success' : 'warning'} size="xs">
              {settings.openingConfirmed ? 'Confirmed & Locked' : 'Pending'}
            </Badge>
          </div>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            confirmOpeningBalancesBatch
          </span>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">City Bank (Opening)</div>
              <div className="text-lg font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                {fmt(OPENING_SETUP_CITY_BANK_BALANCE)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                হুবহু 4091.77
              </div>
            </div>
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">তারিখ (Opening Date)</div>
              <div className="text-lg font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                {OPENING_SETUP_DATE}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Cash in hand ও বাকি সব অ্যাকাউন্ট: ৳0.00
              </div>
            </div>
            <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">বর্তমান City Bank অবস্থা</div>
              <div className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-1">
                {loading
                  ? 'যাচাই করা হচ্ছে...'
                  : openingGuard.cityBankCount === 0
                    ? 'সিডেড নয় (প্রথমবার সেটআপ)'
                    : `${openingGuard.cityBankCount}টি অ্যাকাউন্ট · ${
                        openingGuard.cityBankBalance !== null
                          ? fmt(openingGuard.cityBankBalance)
                          : '—'
                      }`}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                মোট বিদ্যমান অ্যাকাউন্ট: {accounts.length}টি
              </div>
            </div>
          </div>

          {!openingGuard.canConfirm && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-bold text-rose-700 dark:text-rose-300">
                <AlertTriangle size={14} />
                <span>Opening Balance বোতাম নিষ্ক্রিয় রাখা হয়েছে:</span>
              </div>
              <ul className="list-disc pl-5 text-xs text-rose-700 dark:text-rose-300 space-y-0.5">
                {openingGuard.reasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>
          )}

          {openingSuccessMsg && (
            <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 flex items-center gap-2 text-xs text-emerald-800 dark:text-emerald-300 font-medium">
              <CheckCircle2 size={15} />
              <span>{openingSuccessMsg}</span>
            </div>
          )}

          {openingError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
              {openingError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              এটি সরাসরি <code className="font-mono">fin_accounts</code> এডিট করে না — বিদ্যমান{' '}
              <code className="font-mono">confirmOpeningBalancesBatch</code> দিয়ে{' '}
              <code className="font-mono">fin_ledger</code> ও <code className="font-mono">fin_audit</code>-এ লেখে।
            </span>
            <Button
              variant="primary"
              size="sm"
              disabled={!openingGuard.canConfirm || loading || openingSubmitting}
              onClick={() => {
                setOpeningError(null);
                setOpeningConfirmOpen(true);
              }}
              leftIcon={<ShieldCheck size={14} />}
            >
              Opening Balance কনফার্ম করুন
            </Button>
          </div>
        </div>
      </Card>

      {/* Section (খ): 9 Pre-filled Historical Expenses */}
      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/50">
          <div className="flex flex-wrap items-center gap-2">
            <History size={16} className="text-sky-600 dark:text-sky-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              খ) ৯টি ঐতিহাসিক খরচ (Historical / affectsBalance: false)
            </h2>
            <Badge variant="info" size="xs">
              Historical
            </Badge>
            <Badge variant="warning" size="xs">
              {HISTORICAL_EXPENSE_APPROX_NOTE}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="xs" onClick={handleResetPresets}>
              ডিফল্টে রিসেট
            </Button>
          </div>
        </div>

        <div className="p-4 space-y-4">
          <div className="p-3 rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/30 flex items-start gap-2 text-xs text-sky-900 dark:text-sky-200">
            <ShieldCheck size={15} className="shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
            <div>
              <strong>কোনো অ্যাকাউন্টের ব্যালেন্স বদলাবে না।</strong> প্রতিটি এন্ট্রি{' '}
              <code className="font-mono text-[11px]">Dr Expense / Cr Opening Adjustment (3900)</code>,{' '}
              <code className="font-mono text-[11px]">accountIds: []</code>,{' '}
              <code className="font-mono text-[11px]">isHistorical: true</code>,{' '}
              <code className="font-mono text-[11px]">isPreOpening: true</code>,{' '}
              <code className="font-mono text-[11px]">isOpening: false</code> হিসেবে{' '}
              মার্চ ২০২৬ (<code className="font-mono text-[11px]">{HISTORICAL_EXPENSE_DEFAULT_DATE}</code>)-এর Expense ও P&amp;L রিপোর্টে দেখাবে। মালিক:{' '}
              <strong>{HISTORICAL_EXPENSE_DEFAULT_OWNER}</strong>।
            </div>
          </div>

          <div className="overflow-x-auto -mx-4 sm:mx-0">
            <table className="w-full text-xs border-collapse min-w-[680px]">
              <thead>
                <tr className="border-y border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 text-left text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2 px-3 w-8">#</th>
                  <th className="py-2 px-3">বিবরণ (মালিক: SAT)</th>
                  <th className="py-2 px-3 w-36">ক্যাটাগরি (COA)</th>
                  <th className="py-2 px-3 w-32">তারিখ</th>
                  <th className="py-2 px-3 w-28 text-right">পরিমাণ (৳)</th>
                  <th className="py-2 px-3 w-28 text-center">স্ট্যাটাস</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((row, idx) => {
                  const ledgerId = toHistoricalLedgerId(row.idempotencyKey);
                  const alreadyPosted = existingHistoricalIds.has(ledgerId);
                  return (
                    <tr
                      key={row.idempotencyKey}
                      className={alreadyPosted ? 'bg-emerald-50/30 dark:bg-emerald-950/10' : ''}
                    >
                      <td className="py-2 px-3 font-mono text-slate-500">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            onChange={(e) =>
                              handleRowChange(idx, { selected: e.target.checked })
                            }
                            className="rounded border-slate-300 dark:border-slate-600"
                          />
                          <span>{idx + 1}</span>
                        </label>
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {row.title}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          Key: {ledgerId} · {row.note}
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <select
                          value={row.categoryName}
                          onChange={(e) => handleCategoryChange(idx, e.target.value)}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-800 dark:text-slate-100"
                        >
                          {expenseCategories.map((cat) => (
                            <option key={cat.id} value={cat.name}>
                              {cat.name} ({cat.coaCode})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="date"
                          value={row.date}
                          onChange={(e) => handleRowChange(idx, { date: e.target.value })}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono text-slate-800 dark:text-slate-100"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={row.amount}
                          onChange={(e) =>
                            handleRowChange(idx, {
                              amount: Number(e.target.value),
                            })
                          }
                          className="w-full text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-mono font-semibold text-slate-900 dark:text-white tabular-nums"
                        />
                      </td>
                      <td className="py-2 px-3 text-center">
                        {alreadyPosted ? (
                          <Badge variant="success" size="xs">
                            বসানো আছে
                          </Badge>
                        ) : (
                          <Badge variant="neutral" size="xs">
                            অপেক্ষমান
                          </Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/60">
                  <td colSpan={4} className="py-2.5 px-3 text-xs font-bold text-slate-800 dark:text-slate-100">
                    মোট ({rows.length}টি খরচ · নির্বাচিত {selectedRows.length}টি = {fmt(selectedTotal)})
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono font-bold text-sm text-slate-900 dark:text-white tabular-nums">
                    {fmt(totalHistoricalAmount)}
                  </td>
                  <td className="py-2.5 px-3 text-center text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                    Balance ৳0 প্রভাব
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {lastBatchResult && (
            <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-300 space-y-0.5">
              <div className="font-bold flex items-center gap-1.5">
                <CheckCircle2 size={14} />
                <span>সর্বশেষ ব্যাচ ফলাফল</span>
              </div>
              <div>
                নতুন বসানো হয়েছে: <strong>{lastBatchResult.postedEntries.length}টি</strong> (মোট{' '}
                <strong>{fmt(lastBatchResult.totalPostedAmount)}</strong>) · ডুপ্লিকেট বাদ:{' '}
                <strong>{lastBatchResult.skippedIds.length}টি</strong>
              </div>
            </div>
          )}

          {histError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
              {histError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {allAlreadyPosted
                ? 'সব ৯টি Historical খরচ আগেই বসানো আছে। পুনরায় চাপলে ডুপ্লিকেট তৈরি হবে না।'
                : 'আগে থেকে তৈরি idempotency key ব্যবহার করা হয়, তাই ডাবল ক্লিকে ডুপ্লিকেট হবে না।'}
            </span>
            <Button
              variant="primary"
              size="sm"
              disabled={loading || histSubmitting || selectedRows.length === 0}
              onClick={() => {
                setHistError(null);
                setHistConfirmOpen(true);
              }}
              leftIcon={<History size={14} />}
            >
              সব বসাও ({selectedRows.length}টি · {fmt(selectedTotal)})
            </Button>
          </div>
        </div>
      </Card>

      {/* Confirm Modal (ক): Opening Balance Preset */}
      <Modal
        isOpen={openingConfirmOpen}
        onClose={() => !openingSubmitting && setOpeningConfirmOpen(false)}
        title="Opening Balance নিশ্চিতকরণ"
        size="md"
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200">
            নিশ্চিত করলে <code className="font-mono">confirmOpeningBalancesBatch</code> চলবে এবং Opening Balance স্থায়ীভাবে lock হয়ে যাবে।
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
            <div className="flex justify-between p-2.5">
              <span className="text-slate-500">অ্যাকাউন্ট</span>
              <span className="font-semibold text-slate-900 dark:text-white">City Bank</span>
            </div>
            <div className="flex justify-between p-2.5">
              <span className="text-slate-500">পরিমাণ</span>
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                {fmt(OPENING_SETUP_CITY_BANK_BALANCE)}
              </span>
            </div>
            <div className="flex justify-between p-2.5">
              <span className="text-slate-500">তারিখ</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white">
                {OPENING_SETUP_DATE}
              </span>
            </div>
            <div className="flex justify-between p-2.5">
              <span className="text-slate-500">Cash in hand ও অন্য সব অ্যাকাউন্ট</span>
              <span className="font-mono text-slate-700 dark:text-slate-300">৳0.00</span>
            </div>
          </div>
          {openingError && (
            <div className="p-2.5 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 font-medium break-words max-h-28 overflow-y-auto">
              {openingError}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={openingSubmitting}
              onClick={() => setOpeningConfirmOpen(false)}
            >
              বাতিল
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!openingGuard.canConfirm || openingSubmitting}
              onClick={handleConfirmOpeningPreset}
            >
              {openingSubmitting ? 'সংরক্ষণ হচ্ছে...' : 'হ্যাঁ, Opening Balance বসাও'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Confirm Modal (খ): 9 Historical Expenses */}
      <Modal
        isOpen={histConfirmOpen}
        onClose={() => !histSubmitting && setHistConfirmOpen(false)}
        title="Historical খরচ বসানোর নিশ্চিতকরণ"
        size="lg"
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/30 text-sky-900 dark:text-sky-200">
            <strong>কোনো অ্যাকাউন্টের ব্যালেন্স বদলাবে না (affectsBalance: false)।</strong>{' '}
            আগেই বসানো থাকা idempotency key স্বয়ংক্রিয়ভাবে বাদ পড়বে।
          </div>
          <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
            {selectedRows.map((row, idx) => {
              const lid = toHistoricalLedgerId(row.idempotencyKey);
              const dup = existingHistoricalIds.has(lid);
              return (
                <div
                  key={row.idempotencyKey}
                  className="flex items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">
                      {idx + 1}. {row.title}{' '}
                      {dup && (
                        <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                          (আগেই বসানো — বাদ পড়বে)
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {row.categoryName} ({row.coaCode || '5900'}) · {row.date} · {row.owner || 'SAT'}
                    </div>
                  </div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white shrink-0 tabular-nums">
                    {fmt(Number(row.amount) || 0)}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between px-1 font-bold text-sm text-slate-900 dark:text-white">
            <span>মোট ({selectedRows.length}টি নির্বাচিত)</span>
            <span className="font-mono tabular-nums">{fmt(selectedTotal)}</span>
          </div>
          {histError && (
            <div className="text-rose-600 dark:text-rose-400 font-medium">{histError}</div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button
              variant="ghost"
              size="sm"
              disabled={histSubmitting}
              onClick={() => setHistConfirmOpen(false)}
            >
              বাতিল
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={histSubmitting || selectedRows.length === 0}
              onClick={handleConfirmHistoricalBatch}
            >
              {histSubmitting ? 'বসানো হচ্ছে...' : 'নিশ্চিত, সব বসাও'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default FinanceOpeningSetupView;
