import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardCheck,
  Landmark,
  AlertTriangle,
  CheckCircle2,
  Package,
  Link2,
  Plus,
  Trash2,
  Lock,
  Info,
  AlertCircle,
  BookOpen,
} from 'lucide-react';
import type {
  FinAccount,
  FinCourier,
  FinOpeningLinkedPaymentMatch,
  FinOpeningWizardPayload,
  FinReceivableEntry,
  FinReceivableType,
  FinSettings,
  Product,
  UserProfile,
} from '../../types';
import {
  confirmOpeningBalancesBatch,
  findExistingPreOrderAdvanceMatch,
  getDefaultFinSettings,
  getFinAccounts,
  getFinCouriers,
  getFinReceivables,
  getFinSettings,
} from '../../finance/finDb';
import { formatBDTAmount, roundMoney2 } from '../../finance/format';
import { COA_CODES } from '../../finance/chartOfAccounts';
import {
  computeActiveCatalogInventoryAtCost,
  computeOpeningReconciliation,
  createDefaultOpeningPayload,
  DEFAULT_EXPENSE_COA_OPTIONS,
} from '../../finance/openingDefaults';
import { getInventoryDashboardSummary } from '../../firebase/db';
import { Badge, Button, Card, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar, FinanceTabId } from './FinanceHeaderBar';
import { NumberInput } from './NumberInput';

interface FinanceOpeningWizardProps {
  user: UserProfile;
  products?: Product[];
  onNavigate: (tab: FinanceTabId) => void;
}

export const FinanceOpeningWizard: React.FC<FinanceOpeningWizardProps> = ({
  user,
  products: externalProducts,
  onNavigate,
}) => {
  const { showToast } = useToast();
  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [payload, setPayload] = useState<FinOpeningWizardPayload>(createDefaultOpeningPayload);
  const [linkedPayment, setLinkedPayment] = useState<FinOpeningLinkedPaymentMatch | null>(null);
  const [paymentChecked, setPaymentChecked] = useState(false);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [summaryInventory, setSummaryInventory] = useState<{
    totalValue: number;
    productCount: number;
    unitCount: number;
  } | null>(null);

  // Post-confirmation locked view state
  const [confirmedAccounts, setConfirmedAccounts] = useState<FinAccount[]>([]);
  const [confirmedCouriers, setConfirmedCouriers] = useState<FinCourier[]>([]);
  const [confirmedReceivables, setConfirmedReceivables] = useState<FinReceivableEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  // Add custom opening due/payable item
  const [customType, setCustomType] = useState<FinReceivableType>('customer_due_opening');
  const [customPerson, setCustomPerson] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customAmount, setCustomAmount] = useState<number | null>(0);

  const externalProductsRef = useRef(externalProducts);
  externalProductsRef.current = externalProducts;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const loadWizardData = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const loadedSettings = await getFinSettings({ forceRefresh });
        setSettings(loadedSettings);

        if (loadedSettings.openingConfirmed) {
          const [accs, couriers, recs, invSummary] = await Promise.all([
            getFinAccounts({ forceRefresh }),
            getFinCouriers({ forceRefresh }),
            getFinReceivables({ forceRefresh }),
            getInventoryDashboardSummary(forceRefresh).catch(() => null),
          ]);
          setConfirmedAccounts(accs);
          setConfirmedCouriers(couriers);
          setConfirmedReceivables(recs);
          if (invSummary) {
            setSummaryInventory({
              totalValue: Number(invSummary.totalValuation || 0),
              productCount: Number(invSummary.activeProductsCount || 0),
              unitCount: Number(invSummary.totalStockUnits || 0),
            });
          }
          setLinkedPayment(null);
        } else {
          // Do NOT load the full product catalog or scan payments on mount.
          // Read only dashboard_summary/inventory (1 doc) for stock valuation.
          const invSummary = await getInventoryDashboardSummary(forceRefresh).catch(() => null);
          if (invSummary) {
            setSummaryInventory({
              totalValue: Number(invSummary.totalValuation || 0),
              productCount: Number(invSummary.activeProductsCount || 0),
              unitCount: Number(invSummary.totalStockUnits || 0),
            });
          }
        }
      } catch (err: any) {
        const msg = err?.message || 'Failed to load opening balance preview.';
        setErrorMsg(msg);
        showToastRef.current(msg, 'error');
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const handleCheckExistingPayment = useCallback(async () => {
    setCheckingPayment(true);
    try {
      const match = await findExistingPreOrderAdvanceMatch(600);
      setLinkedPayment(match);
      setPaymentChecked(true);
      if (match) {
        showToastRef.current(
          `Found matching Pre-Order advance ${match.preOrderNumber || match.preOrderId}.`,
          'success'
        );
      } else {
        showToastRef.current('No matching ৳600 Pre-Order payment found.', 'info');
      }
    } catch (err: any) {
      showToastRef.current(err?.message || 'Failed to check existing Pre-Order payments.', 'error');
    } finally {
      setCheckingPayment(false);
    }
  }, []);

  useEffect(() => {
    void loadWizardData(false);
  }, [loadWizardData]);

  const fmt = useCallback(
    (amt: number) => formatBDTAmount(amt, settings.numberFormat),
    [settings.numberFormat]
  );

  const inventoryStats = useMemo(() => {
    if (summaryInventory) return summaryInventory;
    if (externalProducts && externalProducts.length > 0) {
      return computeActiveCatalogInventoryAtCost(externalProducts);
    }
    return { totalValue: 0, productCount: 0, unitCount: 0 };
  }, [summaryInventory, externalProducts]);

  const reconciliation = useMemo(
    () => computeOpeningReconciliation(payload, inventoryStats.totalValue),
    [payload, inventoryStats.totalValue]
  );

  const handleExpenseAmountChange = (id: string, next: number | null) => {
    setPayload((prev) => ({
      ...prev,
      expenses: prev.expenses.map((row) =>
        row.id === id ? { ...row, amount: roundMoney2(next ?? 0) } : row
      ),
    }));
  };

  const handleExpenseMetaChange = (
    id: string,
    field: 'description' | 'coaCode',
    val: string
  ) => {
    setPayload((prev) => ({
      ...prev,
      expenses: prev.expenses.map((row) => {
        if (row.id !== id) return row;
        if (field === 'coaCode') {
          const opt = DEFAULT_EXPENSE_COA_OPTIONS.find((o) => o.code === val);
          return { ...row, coaCode: val, coaName: opt?.name || row.coaName };
        }
        return { ...row, description: val };
      }),
    }));
  };

  const handleLossChange = (id: string, field: 'description' | 'amount', val: string | number | null) => {
    setPayload((prev) => ({
      ...prev,
      losses: prev.losses.map((row) => {
        if (row.id !== id) return row;
        if (field === 'amount') return { ...row, amount: roundMoney2(Number(val ?? 0)) };
        return { ...row, description: String(val ?? '') };
      }),
    }));
  };

  const handleAddCustomItem = () => {
    const amt = roundMoney2(customAmount ?? 0);
    if (!customPerson.trim() || !(amt > 0)) return;
    setPayload((prev) => ({
      ...prev,
      customItems: [
        ...prev.customItems,
        {
          id: `custom_${Date.now()}`,
          type: customType,
          personName: customPerson.trim(),
          description: customDesc.trim() || customPerson.trim(),
          amount: amt,
        },
      ],
    }));
    setCustomPerson('');
    setCustomDesc('');
    setCustomAmount(0);
  };

  const handleRemoveCustomItem = (id: string) => {
    setPayload((prev) => ({
      ...prev,
      customItems: prev.customItems.filter((item) => item.id !== id),
    }));
  };

  const handleConfirmOpening = async () => {
    setConfirming(true);
    setErrorMsg(null);
    try {
      const nextSettings = await confirmOpeningBalancesBatch({
        payload,
        linkedPreOrderPayment: linkedPayment,
        user,
      });
      setSettings(nextSettings);
      setConfirmModalOpen(false);
      showToast(`Opening Balances confirmed and locked for ${nextSettings.openingDate}.`, 'success');
      await loadWizardData(true);
    } catch (err: any) {
      let msg = err?.message || 'Failed to confirm opening balances.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain string
      }
      setErrorMsg(msg);
      showToast(msg, 'error');
      setConfirmModalOpen(false);
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_opening"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadWizardData(true)}
        numberFormat={settings.numberFormat}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* LOCKED VIEW WHEN ALREADY CONFIRMED */}
      {!loading && settings.openingConfirmed ? (
        <div className="space-y-4">
          <Card className="border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/25">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-900 dark:text-emerald-200">
                  <Lock size={16} />
                  <span>Opening Balances Confirmed &amp; Locked ({settings.openingDate})</span>
                </div>
                <p className="text-xs text-emerald-800 dark:text-emerald-300/90">
                  Confirmed by {settings.openingConfirmedByName || 'Super Admin'}. Accounts, couriers, pre-opening expenses/losses, and opening receivables are permanently recorded in the append-only ledger.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigate('fin_accounts')}
                  leftIcon={<Landmark size={14} />}
                >
                  View Accounts
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => onNavigate('fin_transactions')}
                  leftIcon={<BookOpen size={14} />}
                >
                  View Opening Ledger
                </Button>
              </div>
            </div>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card
              header={<h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">Seeded Accounts ({confirmedAccounts.length})</h3>}
              padding="sm"
            >
              <div className="space-y-2">
                {confirmedAccounts.map((acc) => (
                  <div key={acc.id} className="flex items-center justify-between text-xs py-1 border-b border-slate-100 dark:border-slate-800 last:border-0">
                    <span className="font-medium text-slate-800 dark:text-slate-200">{acc.name}</span>
                    <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                      Opening {fmt(acc.openingBalance)}
                    </span>
                  </div>
                ))}
              </div>
            </Card>

            <Card
              header={<h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">Seeded Couriers ({confirmedCouriers.length})</h3>}
              padding="sm"
            >
              <div className="space-y-2">
                {confirmedCouriers.map((c) => (
                  <div key={c.id} className="flex items-center justify-between text-xs py-1 border-b border-slate-100 dark:border-slate-800 last:border-0">
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">{c.name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{c.coverageNote}</div>
                    </div>
                    <Badge variant={c.deliveryType === 'own_delivery' ? 'gold' : 'neutral'} size="xs">
                      {c.deliveryType === 'own_delivery' ? 'Own Delivery' : 'External'}
                    </Badge>
                  </div>
                ))}
              </div>
            </Card>

            <Card
              header={<h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">Opening Receivables &amp; Inventory</h3>}
              padding="sm"
            >
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-600 dark:text-slate-300">Live Inventory at Cost</span>
                  <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                    {fmt(inventoryStats.totalValue)}
                  </span>
                </div>
                {confirmedReceivables.map((rec) => (
                  <div key={rec.id} className="flex items-center justify-between py-1 border-b border-slate-100 dark:border-slate-800 last:border-0">
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">{rec.personName}</div>
                      <div className="text-[10px] uppercase text-slate-500">{rec.type.replace(/_/g, ' ')}</div>
                    </div>
                    <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                      {rec.amount === null ? 'Empty' : fmt(rec.amount)}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
      ) : (
        /* INTERACTIVE READ-ONLY PREVIEW WIZARD (ZERO WRITES UNTIL CONFIRM CLICKED) */
        <div className="space-y-4">
          {/* Wizard Top Banner */}
          <Card padding="sm" className="border-[#D4AF37]/50 bg-linear-to-r from-[#D4AF37]/10 via-white to-white dark:from-[#D4AF37]/10 dark:via-slate-900 dark:to-slate-900">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                    Opening Balances Preview Wizard
                  </h2>
                  <Badge variant="gold" size="xs">Preview Mode — Zero Firestore Writes Yet</Badge>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Review and adjust opening balances as of <strong className="font-mono">{payload.openingDate}</strong> (Asia/Dhaka). Clicking Confirm atomically seeds 5 active Bank/MFS accounts (City Bank, bKash, Nagad, Rocket, RedotPay — Cash in Hand stays disabled at ৳0), 4 couriers, opening double-entry ledger vouchers, and receivables.
                </p>
              </div>
              <Button
                variant="primary"
                size="md"
                disabled={loading}
                onClick={() => setConfirmModalOpen(true)}
                leftIcon={<ClipboardCheck size={15} />}
              >
                Confirm Opening Balances
              </Button>
            </div>
          </Card>

          {/* Important Guidance Callout for Recent bKash ৳570 Sale */}
          <div className="rounded-2xl border border-blue-200 dark:border-blue-800 bg-blue-50/80 dark:bg-blue-950/35 p-3.5 flex items-start gap-2.5 text-xs text-blue-900 dark:text-blue-200">
            <Info size={16} className="shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
            <div className="space-y-1">
              <div className="font-bold">
                Why City Bank Opening is {fmt(2117.27)} (and NOT {fmt(2687.27)})
              </div>
              <p className="leading-relaxed text-blue-800 dark:text-blue-300">
                City Bank starts at <strong>{fmt(2117.27)}</strong> on {payload.openingDate} (consisting of <strong>{fmt(1517.27)}</strong> SAT own money + <strong>{fmt(600)}</strong> linked Pre-Order advance). Your recent <strong>{fmt(570)} bKash sale</strong> will be posted separately via Prompt 3 (Sales Integration), moving City Bank cleanly from {fmt(2117.27)} to {fmt(2687.27)} without double counting.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {/* LEFT 2 COLUMNS: INPUTS & EDITABLE OPENING SECTIONS */}
            <div className="xl:col-span-2 space-y-4">
              {/* Section 1: Owner Capital + City Bank + Seeded Accounts */}
              <Card
                header={
                  <div className="flex items-center justify-between w-full">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      1. Investment &amp; Bank / Mobile Wallet Opening Balances ({payload.openingDate})
                    </span>
                    <Badge variant="neutral" size="xs">5 Active Accounts</Badge>
                  </div>
                }
                padding="sm"
              >
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Company Investment (Capital)
                      </label>
                      <NumberInput
                        value={payload.investmentAmount}
                        onChange={(v) => setPayload((p) => ({ ...p, investmentAmount: v ?? 0 }))}
                        format={settings.numberFormat}
                      />
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        Owner equity baseline (no person name)
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        City Bank Total Balance
                      </label>
                      <NumberInput
                        value={payload.cityBankBalance}
                        onChange={(v) => setPayload((p) => ({ ...p, cityBankBalance: v ?? 0 }))}
                        format={settings.numberFormat}
                      />
                      <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                        Own Money: {fmt(reconciliation.cityBankOwnMoney)}
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Pre-Order Customer Advance Held
                      </label>
                      <NumberInput
                        value={payload.customerAdvanceAmount}
                        onChange={(v) => setPayload((p) => ({ ...p, customerAdvanceAmount: v ?? 0 }))}
                        format={settings.numberFormat}
                      />
                      <span className="text-[10px] text-amber-700 dark:text-amber-300">
                        Liability inside City Bank
                      </span>
                    </div>
                  </div>

                  {/* Linked Pre-Order ৳600 Payment Detection Card */}
                  <div className="rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/70 dark:bg-amber-950/30 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="flex items-start gap-2">
                      <Link2 size={15} className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
                      <div>
                        <div className="font-bold text-amber-900 dark:text-amber-200">
                          {linkedPayment
                            ? `Linked Existing Pre-Order Payment (${fmt(linkedPayment.amount)})`
                            : `Pre-Order Advance Link (${fmt(600)} liability)`}
                        </div>
                        <div className="text-[11px] text-amber-800 dark:text-amber-300/90">
                          {linkedPayment
                            ? `Found ${linkedPayment.preOrderNumber || linkedPayment.preOrderId}${
                                linkedPayment.customerName ? ` • ${linkedPayment.customerName}` : ''
                              } (${linkedPayment.method || 'deposit'}). Linked by reference without creating any duplicate Pre-Order record.`
                            : paymentChecked
                              ? 'Checked recent preOrders/*/payments — no matching ৳600 deposit found. Will credit Customer Advances ৳600.00 inside City Bank opening entry.'
                              : 'Click "Check Existing Payment" to scan recent preOrders/*/payments on demand (0 payment reads until clicked). Will credit Customer Advances ৳600.00 inside City Bank opening entry.'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        isLoading={checkingPayment}
                        onClick={() => void handleCheckExistingPayment()}
                      >
                        {linkedPayment ? 'Re-check Payment' : 'Check Existing Payment'}
                      </Button>
                      <Badge variant={linkedPayment ? 'success' : 'warning'} size="xs">
                        {linkedPayment ? 'Auto-Linked' : 'Opening Liability'}
                      </Badge>
                    </div>
                  </div>

                  {/* Remaining 4 Zero-Opening Mobile Wallets (No Cash in Hand drawer) */}
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      All cash collections route into <strong>City Bank</strong> by default — no physical Cash in Hand drawer is kept.
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          bKash
                        </label>
                        <NumberInput
                          value={payload.bkashBalance}
                          onChange={(v) => setPayload((p) => ({ ...p, bkashBalance: v ?? 0 }))}
                          format={settings.numberFormat}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Nagad
                        </label>
                        <NumberInput
                          value={payload.nagadBalance}
                          onChange={(v) => setPayload((p) => ({ ...p, nagadBalance: v ?? 0 }))}
                          format={settings.numberFormat}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Rocket
                        </label>
                        <NumberInput
                          value={payload.rocketBalance}
                          onChange={(v) => setPayload((p) => ({ ...p, rocketBalance: v ?? 0 }))}
                          format={settings.numberFormat}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          RedotPay
                        </label>
                        <NumberInput
                          value={payload.redotpayBalance}
                          onChange={(v) => setPayload((p) => ({ ...p, redotpayBalance: v ?? 0 }))}
                          format={settings.numberFormat}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </Card>

              {/* Section 2: Pre-Opening Expenses (7 items) & Losses (2 items) */}
              <Card
                header={
                  <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      2. Pre-Opening Expenses &amp; Losses (Before {payload.openingDate})
                    </span>
                    <Badge variant="warning" size="xs">
                      Zero Effect on Cash / Bank Balances
                    </Badge>
                  </div>
                }
                padding="sm"
              >
                <div className="space-y-4">
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    Each line becomes its own append-only ledger entry flagged{' '}
                    <strong>Pre-Opening (Before {payload.openingDate})</strong>. They reduce Expected Net Worth against Opening Capital without touching current bank or cash balances.
                  </p>

                  {/* Expenses Table */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Pre-Opening Expenses ({payload.expenses.length})
                      </h4>
                      <span className="text-xs font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                        Subtotal: {fmt(reconciliation.totalPreOpeningExpenses)}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {payload.expenses.map((exp) => (
                        <div
                          key={exp.id}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200/80 dark:border-slate-800"
                        >
                          <div className="sm:col-span-5">
                            <input
                              type="text"
                              value={exp.description}
                              onChange={(e) => handleExpenseMetaChange(exp.id, 'description', e.target.value)}
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            />
                          </div>
                          <div className="sm:col-span-4">
                            <select
                              value={exp.coaCode}
                              onChange={(e) => handleExpenseMetaChange(exp.id, 'coaCode', e.target.value)}
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-800 dark:text-slate-200"
                            >
                              {DEFAULT_EXPENSE_COA_OPTIONS.map((opt) => (
                                <option key={opt.code} value={opt.code}>
                                  {opt.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-3">
                            <NumberInput
                              value={exp.amount}
                              onChange={(v) => handleExpenseAmountChange(exp.id, v)}
                              format={settings.numberFormat}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Losses Table */}
                  <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Pre-Opening Losses ({payload.losses.length})
                      </h4>
                      <span className="text-xs font-mono font-bold tabular-nums text-rose-700 dark:text-rose-400">
                        Subtotal: {fmt(reconciliation.totalPreOpeningLosses)}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {payload.losses.map((loss) => (
                        <div
                          key={loss.id}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2 rounded-lg bg-rose-50/40 dark:bg-rose-950/20 border border-rose-200/70 dark:border-rose-900/60"
                        >
                          <div className="sm:col-span-7">
                            <input
                              type="text"
                              value={loss.description}
                              onChange={(e) => handleLossChange(loss.id, 'description', e.target.value)}
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            />
                          </div>
                          <div className="sm:col-span-2 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                            COA {COA_CODES.LOSSES} · Losses
                          </div>
                          <div className="sm:col-span-3">
                            <NumberInput
                              value={loss.amount}
                              onChange={(v) => handleLossChange(loss.id, 'amount', v)}
                              format={settings.numberFormat}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </Card>

              {/* Section 3: Other Receivables & Opening Balances */}
              <Card
                header={
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                    3. Other Receivables &amp; Opening Customer / Supplier / Courier Items
                  </span>
                }
                padding="sm"
              >
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="p-2.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/70">
                      <label className="block text-[11px] font-bold text-slate-800 dark:text-slate-100 mb-1">
                        Sakibul (Other Receivable)
                      </label>
                      <NumberInput
                        value={payload.sakibulAmount}
                        onChange={(v) => setPayload((p) => ({ ...p, sakibulAmount: v }))}
                        allowNull
                        placeholder="Empty (optional)"
                        format={settings.numberFormat}
                      />
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        Kept empty unless you enter an amount
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Customer Due Opening
                      </label>
                      <NumberInput
                        value={payload.customerDueOpening}
                        onChange={(v) => setPayload((p) => ({ ...p, customerDueOpening: v ?? 0 }))}
                        format={settings.numberFormat}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Supplier Payable Opening
                      </label>
                      <NumberInput
                        value={payload.supplierPayableOpening}
                        onChange={(v) => setPayload((p) => ({ ...p, supplierPayableOpening: v ?? 0 }))}
                        format={settings.numberFormat}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                        Courier Receivable Opening
                      </label>
                      <NumberInput
                        value={payload.courierReceivableOpening}
                        onChange={(v) => setPayload((p) => ({ ...p, courierReceivableOpening: v ?? 0 }))}
                        format={settings.numberFormat}
                      />
                    </div>
                  </div>

                  {/* Optional Custom Opening Items */}
                  {payload.customItems.length > 0 && (
                    <div className="space-y-1.5">
                      {payload.customItems.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs"
                        >
                          <div>
                            <span className="font-bold text-slate-800 dark:text-slate-100">{item.personName}</span>
                            <span className="ml-2 text-[10px] uppercase text-slate-500">
                              {item.type.replace(/_/g, ' ')}
                            </span>
                            {item.description && (
                              <span className="ml-2 text-slate-500">· {item.description}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold tabular-nums">{fmt(item.amount)}</span>
                            <button
                              type="button"
                              onClick={() => handleRemoveCustomItem(item.id)}
                              className="text-rose-600 hover:text-rose-700 p-1 cursor-pointer"
                              aria-label="Remove item"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 items-center">
                    <div className="sm:col-span-3">
                      <select
                        value={customType}
                        onChange={(e) => setCustomType(e.target.value as FinReceivableType)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-800 dark:text-slate-200"
                      >
                        <option value="other_receivable">Other Receivable</option>
                        <option value="customer_due_opening">Customer Due</option>
                        <option value="supplier_payable_opening">Supplier Payable</option>
                        <option value="courier_receivable_opening">Courier Receivable</option>
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <input
                        type="text"
                        value={customPerson}
                        onChange={(e) => setCustomPerson(e.target.value)}
                        placeholder="Person / Party name"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <input
                        type="text"
                        value={customDesc}
                        onChange={(e) => setCustomDesc(e.target.value)}
                        placeholder="Note (optional)"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <NumberInput
                        value={customAmount}
                        onChange={setCustomAmount}
                        format={settings.numberFormat}
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        fullWidth
                        onClick={handleAddCustomItem}
                        leftIcon={<Plus size={12} />}
                      >
                        Add
                      </Button>
                    </div>
                  </div>
                </div>
              </Card>
            </div>

            {/* RIGHT COLUMN: LIVE RECONCILIATION PANEL */}
            <div className="space-y-4">
              <Card
                header={
                  <div className="flex items-center justify-between w-full">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      Live Reconciliation Panel
                    </span>
                    <Badge variant="gold" size="xs">No Forced Plug</Badge>
                  </div>
                }
                padding="md"
                className="sticky top-4"
              >
                <div className="space-y-3 text-xs">
                  {/* Live Inventory at Cost Box */}
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Package size={15} className="text-[#D4AF37] shrink-0" />
                      <div>
                        <div className="font-bold text-slate-800 dark:text-slate-100">
                          Inventory at Cost (Live)
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {inventoryStats.productCount} products · {inventoryStats.unitCount} units
                        </div>
                      </div>
                    </div>
                    <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                      {fmt(reconciliation.inventoryAtCost)}
                    </span>
                  </div>

                  {/* Step 1: Expected Net Worth */}
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      A. Expected Net Worth
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Company Investment</span>
                      <span className="font-mono tabular-nums">{fmt(reconciliation.investmentAmount)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Pre-Opening Expenses</span>
                      <span className="font-mono tabular-nums text-amber-700 dark:text-amber-300">
                        -{fmt(reconciliation.totalPreOpeningExpenses)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Pre-Opening Losses</span>
                      <span className="font-mono tabular-nums text-rose-700 dark:text-rose-400">
                        -{fmt(reconciliation.totalPreOpeningLosses)}
                      </span>
                    </div>
                    <div className="flex justify-between pt-1.5 border-t border-slate-200 dark:border-slate-800 font-bold text-slate-900 dark:text-white">
                      <span>Expected Net Worth</span>
                      <span className="font-mono tabular-nums">{fmt(reconciliation.expectedNetWorth)}</span>
                    </div>
                  </div>

                  {/* Step 2: Known Assets vs Liabilities */}
                  <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      B. Known Net Worth
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Bank &amp; Cash Accounts</span>
                      <span className="font-mono tabular-nums">{fmt(reconciliation.openingAccountTotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Inventory at Cost</span>
                      <span className="font-mono tabular-nums">{fmt(reconciliation.inventoryAtCost)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Other Receivables (Sakibul etc.)</span>
                      <span className="font-mono tabular-nums">{fmt(reconciliation.otherReceivablesTotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Due + Courier Receivable</span>
                      <span className="font-mono tabular-nums">
                        {fmt(reconciliation.customerDueOpening + reconciliation.courierReceivableOpening)}
                      </span>
                    </div>
                    <div className="flex justify-between font-semibold text-slate-800 dark:text-slate-200 pt-1">
                      <span>Known Assets</span>
                      <span className="font-mono tabular-nums">{fmt(reconciliation.knownAssets)}</span>
                    </div>

                    <div className="flex justify-between text-amber-700 dark:text-amber-300 pt-1">
                      <span>Less: Customer Advances</span>
                      <span className="font-mono tabular-nums">-{fmt(reconciliation.customerAdvanceLiability)}</span>
                    </div>
                    {reconciliation.supplierPayableOpening > 0 && (
                      <div className="flex justify-between text-amber-700 dark:text-amber-300">
                        <span>Less: Supplier Payable</span>
                        <span className="font-mono tabular-nums">-{fmt(reconciliation.supplierPayableOpening)}</span>
                      </div>
                    )}
                    <div className="flex justify-between pt-1.5 border-t border-slate-200 dark:border-slate-800 font-bold text-slate-900 dark:text-white">
                      <span>Known Net Worth</span>
                      <span className="font-mono tabular-nums">{fmt(reconciliation.knownNetWorth)}</span>
                    </div>
                  </div>

                  {/* Step 3: Unexplained Difference */}
                  <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 space-y-1">
                    <div className="flex items-center justify-between font-bold text-amber-900 dark:text-amber-200">
                      <span>Unexplained Difference</span>
                      <span className="font-mono tabular-nums text-sm">
                        {fmt(reconciliation.unexplainedDifference)}
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-800 dark:text-amber-300/90 leading-snug">
                      Expected Net Worth minus Known Net Worth. Shown transparently without inventing or forcing a balancing entry.
                    </p>
                  </div>

                  <Button
                    variant="primary"
                    size="md"
                    fullWidth
                    disabled={loading}
                    onClick={() => setConfirmModalOpen(true)}
                    leftIcon={<CheckCircle2 size={15} />}
                  >
                    Review &amp; Confirm Opening
                  </Button>
                </div>
              </Card>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      <Modal
        isOpen={confirmModalOpen}
        onClose={() => !confirming && setConfirmModalOpen(false)}
        title="Confirm & Lock Opening Balances?"
        subtitle="This creates the initial accounts, couriers, and append-only opening ledger vouchers in a single atomic batch. Opening balances lock once confirmed."
        size="md"
      >
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-start gap-2 text-amber-900 dark:text-amber-200">
            <AlertTriangle size={15} className="shrink-0 mt-0.5" />
            <span>
              Please verify your numbers before confirming. Future adjustments will require an explicit ledger reversal or adjustment entry.
            </span>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Opening Date</span>
              <span className="font-mono font-bold">{payload.openingDate}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Active Bank &amp; Wallet Accounts</span>
              <span className="font-bold">5 (City Bank {fmt(payload.cityBankBalance)}, wallets {fmt(reconciliation.openingAccountTotal - payload.cityBankBalance)})</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Seeded Couriers</span>
              <span className="font-bold">4 (Carrybee, Steadfast, Paperfly, Sky Express)</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Company Investment</span>
              <span className="font-mono font-bold">{fmt(payload.investmentAmount)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Pre-Opening Expenses + Losses</span>
              <span className="font-mono font-bold">
                {fmt(reconciliation.combinedPreOpeningOutflows)} ({payload.expenses.length} exp + {payload.losses.length} losses)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Sakibul Receivable</span>
              <span className="font-mono font-bold">
                {payload.sakibulAmount === null ? 'Empty (not entered)' : fmt(payload.sakibulAmount)}
              </span>
            </div>
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={confirming}
              onClick={() => setConfirmModalOpen(false)}
            >
              Go Back &amp; Edit
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              isLoading={confirming}
              onClick={() => void handleConfirmOpening()}
              leftIcon={<Lock size={13} />}
            >
              Confirm &amp; Post Batch
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default FinanceOpeningWizard;
