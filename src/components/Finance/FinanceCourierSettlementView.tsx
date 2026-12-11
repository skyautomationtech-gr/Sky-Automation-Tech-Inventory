import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileImage,
  Layers,
  Loader2,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Truck,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import type { DocumentSnapshot } from 'firebase/firestore';
import type {
  FinAccount,
  FinCourier,
  FinLedgerEntry,
  FinLedgerLine,
  FinSettings,
  OrderCourierSettlementStatus,
} from '../../types';
import {
  getDefaultFinSettings,
  getFinAccounts,
  getFinCouriers,
  getFinSettings,
  saveFinReceiptAttachment,
} from '../../finance/finDb';
import {
  buildCourierSettlementLines,
  buildDisputeReceivedLaterLines,
  buildDisputeWriteOffLines,
  buildPayCourierPayableLines,
  computeOrderSettlementSnapshot,
  fetchCourierSettlementPage,
  getCourierSettlementLedgerEntryById,
  postCourierReturnTransaction,
  postCourierSettlementTransaction,
  postDisputeResolutionTransaction,
  postPayCourierBalanceTransaction,
  reverseCourierSettlementTransaction,
  type OrderSettlementSnapshot,
} from '../../finance/courierSettlement';
import type { FinanceTabCommonProps } from '../../finance/tabRegistry';
import { formatBDTAmount, formatDigits, formatFinDateLabel, roundMoney2 } from '../../finance/format';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { uploadImage, validateImageUploadFile, type MediaUploadResult } from '../../utils/mediaUpload';
import { formatBrandBadgeMeta, getSellingSubBrands, normalizeSubBrandCode } from '../../utils/subBrands';
import { Badge, Button, Card, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar } from './FinanceHeaderBar';
import { FinReceiptModal } from './FinReceiptModal';
import { NumberInput } from './NumberInput';

type StatusFilter =
  | 'all'
  | 'with_courier'
  | 'delivered_unsettled'
  | 'settled'
  | 'returned'
  | 'disputed';

interface SettleDraftRow {
  orderId: string;
  invoiceLabel: string;
  customerName: string;
  sellingBrand: string;
  codAmount: number;
  bookedCourierFee: number;
  actualCourierFee: number;
  actualReceived: number;
}

const PAGE_SIZE = 30;

export const FinanceCourierSettlementView: React.FC<FinanceTabCommonProps> = ({
  user,
  subBrands,
  companySettings,
  onNavigate,
  onOpenOrder,
}) => {
  const { showToast } = useToast();

  const [settings, setSettings] = useState<FinSettings>(getDefaultFinSettings);
  const [accounts, setAccounts] = useState<FinAccount[]>([]);
  const [couriers, setCouriers] = useState<FinCourier[]>([]);
  const [orders, setOrders] = useState<OrderSettlementSnapshot['order'][]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [lastDoc, setLastDoc] = useState<DocumentSnapshot | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingReceiptId, setLoadingReceiptId] = useState<string | null>(null);
  const [courierReceivableNet, setCourierReceivableNet] = useState(0);
  const [courierPayableNet, setCourierPayableNet] = useState(0);
  const [deliveryHeldNet, setDeliveryHeldNet] = useState(0);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & Pagination (default to delivered_unsettled to minimize reads)
  const [courierFilter, setCourierFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('delivered_unsettled');
  const [brandFilter, setBrandFilter] = useState<string>('ALL');
  const [searchText, setSearchText] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<string>>(() => new Set());

  // Settle Modal (Single or Multi-order batch)
  const [settleOpen, setSettleOpen] = useState(false);
  const [settleStep, setSettleStep] = useState<'form' | 'preview'>('form');
  const [settleCourierId, setSettleCourierId] = useState('');
  const [settleCourierName, setSettleCourierName] = useState('');
  const [settleRows, setSettleRows] = useState<SettleDraftRow[]>([]);
  const [settleDate, setSettleDate] = useState(() => getDhakaIsoDate());
  const [settleAccountId, setSettleAccountId] = useState('city_bank');
  const [settleRefNo, setSettleRefNo] = useState('');
  const [settleNote, setSettleNote] = useState('');
  const [settleSubmitting, setSettleSubmitting] = useState(false);
  const [settleError, setSettleError] = useState<string | null>(null);

  // Background receipt photo upload
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [receiptFileName, setReceiptFileName] = useState('');
  const [receiptUploadState, setReceiptUploadState] = useState<'idle' | 'uploading' | 'ready' | 'error'>('idle');
  const [receiptUploadPct, setReceiptUploadPct] = useState(0);
  const [receiptResult, setReceiptResult] = useState<MediaUploadResult | null>(null);
  const receiptPromiseRef = useRef<Promise<MediaUploadResult> | null>(null);
  const receiptAbortRef = useRef<AbortController | null>(null);

  // Resolve Dispute Modal
  const [disputeTarget, setDisputeTarget] = useState<OrderSettlementSnapshot | null>(null);
  const [disputeMode, setDisputeMode] = useState<'received_later' | 'written_off'>('received_later');
  const [disputeRecvAmt, setDisputeRecvAmt] = useState<number | null>(0);
  const [disputeDate, setDisputeDate] = useState(() => getDhakaIsoDate());
  const [disputeAccountId, setDisputeAccountId] = useState('city_bank');
  const [disputeRefNo, setDisputeRefNo] = useState('');
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeSubmitting, setDisputeSubmitting] = useState(false);
  const [disputeError, setDisputeError] = useState<string | null>(null);

  // Mark Returned Modal
  const [returnTarget, setReturnTarget] = useState<OrderSettlementSnapshot | null>(null);
  const [returnDate, setReturnDate] = useState(() => getDhakaIsoDate());
  const [returnOutcome, setReturnOutcome] = useState('Customer unreachable / returned to warehouse');
  const [returnFee, setReturnFee] = useState<number | null>(0);
  const [returnPayAccId, setReturnPayAccId] = useState(''); // empty => Courier Payable (2300)
  const [returnAllowOverdraft, setReturnAllowOverdraft] = useState(false);
  const [returnOverdraftReason, setReturnOverdraftReason] = useState('');
  const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);

  // Pay Courier Payable / Pay Prepaid Order Fee Modal
  const [payBalanceOpen, setPayBalanceOpen] = useState(false);
  const [payBalanceMode, setPayBalanceMode] = useState<'pay_payable' | 'pay_prepaid_order_fee'>('pay_payable');
  const [payTargetSnapshot, setPayTargetSnapshot] = useState<OrderSettlementSnapshot | null>(null);
  const [payCourierName, setPayCourierName] = useState('Carrybee');
  const [payAmount, setPayAmount] = useState<number | null>(0);
  const [payDate, setPayDate] = useState(() => getDhakaIsoDate());
  const [payAccountId, setPayAccountId] = useState('city_bank');
  const [payRefNo, setPayRefNo] = useState('');
  const [payNote, setPayNote] = useState('');
  const [payAllowOverdraft, setPayAllowOverdraft] = useState(false);
  const [payOverdraftReason, setPayOverdraftReason] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  // Reverse Settlement Modal & Receipt Viewer
  const [reverseTarget, setReverseTarget] = useState<OrderSettlementSnapshot | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseAllowOverdraft, setReverseAllowOverdraft] = useState(false);
  const [reverseOverdraftReason, setReverseOverdraftReason] = useState('');
  const [reverseSubmitting, setReverseSubmitting] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [receiptModalEntry, setReceiptModalEntry] = useState<FinLedgerEntry | null>(null);

  const loadWorkspace = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [loadedSettings, loadedAccounts, loadedCouriers, page] = await Promise.all([
          getFinSettings({ forceRefresh }),
          getFinAccounts({ forceRefresh }),
          getFinCouriers({ forceRefresh }),
          fetchCourierSettlementPage({
            statusFilter,
            pageSize: PAGE_SIZE,
            cursor: null,
            includeSummary: true,
          }),
        ]);
        setSettings(loadedSettings);
        setAccounts(loadedAccounts);
        setCouriers(loadedCouriers);
        setOrders(page.orders);
        setHasMore(page.hasMore);
        setLastDoc(page.lastDoc);
        setCourierReceivableNet(page.courierReceivableNet);
        setCourierPayableNet(page.courierPayableNet);
        setDeliveryHeldNet(page.deliveryHeldNet);
        setSelectedOrderIds(new Set());
      } catch (err: any) {
        const msg = err?.message || 'Failed to load Courier Settlement workspace.';
        setErrorMsg(msg);
        showToast(msg, 'error');
      } finally {
        setLoading(false);
      }
    },
    [statusFilter, showToast]
  );

  const handleLoadMoreOrders = async () => {
    if (!hasMore || !lastDoc || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchCourierSettlementPage({
        statusFilter,
        pageSize: PAGE_SIZE,
        cursor: lastDoc,
        includeSummary: false,
      });
      setOrders((prev) => {
        const seen = new Set(prev.map((o) => o.id));
        return [...prev, ...page.orders.filter((o) => !seen.has(o.id))];
      });
      setHasMore(page.hasMore);
      setLastDoc(page.lastDoc);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load more courier orders.', 'error');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleOpenLazyReceipt = async (ledgerId: string) => {
    if (!ledgerId || loadingReceiptId) return;
    setLoadingReceiptId(ledgerId);
    try {
      const entry = await getCourierSettlementLedgerEntryById(ledgerId);
      if (!entry) {
        showToast('Settlement ledger entry not found.', 'warning');
        return;
      }
      setReceiptModalEntry(entry);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load settlement receipt.', 'error');
    } finally {
      setLoadingReceiptId(null);
    }
  };

  useEffect(() => {
    void loadWorkspace(false);
  }, [loadWorkspace]);

  const numFmt = settings.numberFormat;
  const thresholdDays = Math.max(1, settings.courierUnsettledThresholdDays || 7);
  const fmt = useCallback((amt: number) => formatBDTAmount(amt, numFmt), [numFmt]);

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.active && a.id !== 'cash_in_hand'),
    [accounts]
  );
  const sellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { companySettings }),
    [subBrands, companySettings]
  );
  const externalCouriers = useMemo(
    () => couriers.filter((c) => c.deliveryType === 'external_courier' && c.active !== false),
    [couriers]
  );

  const todayIso = useMemo(() => getDhakaIsoDate(), []);

  // Build OrderSettlementSnapshot for external-courier orders only (Sky Express own_delivery excluded)
  const externalSnapshots = useMemo(() => {
    return orders
      .map((o) => computeOrderSettlementSnapshot(o, couriers, thresholdDays, todayIso))
      .filter((snap) => !snap.isOwnDelivery);
  }, [orders, couriers, thresholdDays, todayIso]);

  // Per-external-courier summary cards
  const courierSummaryCards = useMemo(() => {
    return externalCouriers.map((c) => {
      const cSnaps = externalSnapshots.filter((s) => s.courierId === c.id);
      const unsettled = cSnaps.filter(
        (s) => s.settlementStatus === 'delivered_unsettled' || s.settlementStatus === 'disputed'
      );
      const inTransit = cSnaps.filter((s) => s.settlementStatus === 'with_courier');
      const receivable = roundMoney2(
        cSnaps.reduce((sum, s) => {
          if (s.settlementStatus === 'disputed') return sum + s.shortfallAmount;
          if (s.settlementStatus === 'with_courier' || s.settlementStatus === 'delivered_unsettled') {
            return sum + s.expectedRemit;
          }
          return sum;
        }, 0)
      );
      const oldestUnsettledAge = unsettled.reduce((max, s) => Math.max(max, s.ageDays), 0);
      const overdueCount = unsettled.filter((s) => s.isOverdue).length;
      return {
        courier: c,
        totalCount: cSnaps.length,
        inTransitCount: inTransit.length,
        unsettledCount: unsettled.length,
        oldestUnsettledAge,
        overdueCount,
        isOverdue: oldestUnsettledAge > thresholdDays,
        receivable,
      };
    });
  }, [externalCouriers, externalSnapshots, thresholdDays]);

  const totalOverdueCount = useMemo(
    () => externalSnapshots.filter((s) => s.isOverdue).length,
    [externalSnapshots]
  );

  const filteredSnapshots = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const normBrand = brandFilter !== 'ALL' ? normalizeSubBrandCode(brandFilter) : 'ALL';
    return externalSnapshots.filter((snap) => {
      if (courierFilter !== 'all' && snap.courierId !== courierFilter) return false;
      if (statusFilter !== 'all' && snap.settlementStatus !== statusFilter) return false;
      if (normBrand !== 'ALL') {
        const orderBrand = normalizeSubBrandCode(snap.order.subBrand || '') || 'UNASSIGNED';
        if (orderBrand !== normBrand) return false;
      }
      if (q) {
        const hay = `${snap.invoiceLabel} ${snap.order.id} ${snap.order.customerName} ${snap.order.customerPhone || ''} ${
          snap.order.courierSettlementRef || ''
        } ${snap.courierName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [externalSnapshots, courierFilter, statusFilter, brandFilter, searchText]);

  useEffect(() => {
    setPageIndex(0);
  }, [courierFilter, statusFilter, brandFilter, searchText]);

  const totalPages = Math.max(1, Math.ceil(filteredSnapshots.length / PAGE_SIZE));
  const pagedSnapshots = useMemo(() => {
    const safeIdx = Math.min(pageIndex, totalPages - 1);
    const start = safeIdx * PAGE_SIZE;
    return filteredSnapshots.slice(start, start + PAGE_SIZE);
  }, [filteredSnapshots, pageIndex, totalPages]);

  const selectedSnapshots = useMemo(
    () => externalSnapshots.filter((s) => selectedOrderIds.has(s.order.id)),
    [externalSnapshots, selectedOrderIds]
  );

  const activeBatchCourierId = selectedSnapshots[0]?.courierId || null;

  const toggleSelectOrder = (snap: OrderSettlementSnapshot) => {
    if (snap.settlementStatus !== 'delivered_unsettled' || snap.codAmount <= 0) return;
    setSelectedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(snap.order.id)) {
        next.delete(snap.order.id);
        return next;
      }
      if (activeBatchCourierId && activeBatchCourierId !== snap.courierId) {
        showToast('Batch settlement requires orders from one external courier at a time.', 'warning');
        return prev;
      }
      if (next.size >= 20) {
        showToast('Maximum 20 orders can be settled in one atomic batch.', 'warning');
        return prev;
      }
      next.add(snap.order.id);
      return next;
    });
  };

  // Receipt upload helpers
  const resetReceiptState = useCallback(() => {
    if (receiptAbortRef.current) {
      receiptAbortRef.current.abort();
      receiptAbortRef.current = null;
    }
    if (receiptPreviewUrl) {
      URL.revokeObjectURL(receiptPreviewUrl);
    }
    setReceiptPreviewUrl(null);
    setReceiptFileName('');
    setReceiptUploadState('idle');
    setReceiptUploadPct(0);
    setReceiptResult(null);
    receiptPromiseRef.current = null;
  }, [receiptPreviewUrl]);

  const handleReceiptFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const err = validateImageUploadFile(file);
    if (err) {
      setSettleError(err);
      e.target.value = '';
      return;
    }
    resetReceiptState();
    const preview = URL.createObjectURL(file);
    setReceiptPreviewUrl(preview);
    setReceiptFileName(file.name);
    setReceiptUploadState('uploading');
    setReceiptUploadPct(10);

    const ac = new AbortController();
    receiptAbortRef.current = ac;
    const uploadPromise = uploadImage(file, {
      folderPath: 'finance/courier-statements',
      visibility: 'public',
      maxDimension: 1280,
      quality: 0.8,
      generateThumb: true,
      signal: ac.signal,
      onProgress: (pct) => setReceiptUploadPct(pct),
    });
    receiptPromiseRef.current = uploadPromise;

    uploadPromise
      .then((res) => {
        if (ac.signal.aborted) return;
        setReceiptResult(res);
        setReceiptUploadState('ready');
        setReceiptUploadPct(100);
      })
      .catch((uploadErr: any) => {
        if (ac.signal.aborted) return;
        setReceiptUploadState('error');
        showToast(
          `Statement photo upload failed (${uploadErr?.message || 'network'}). Settlement can still be saved.`,
          'warning'
        );
      });
  };

  // Open Settle Modal (single or batch)
  const openSettleModalForSnapshots = (targets: OrderSettlementSnapshot[]) => {
    const eligible = targets.filter(
      (s) =>
        (s.settlementStatus === 'delivered_unsettled' || s.settlementStatus === 'with_courier') &&
        s.codAmount > 0
    );
    if (eligible.length === 0) {
      showToast('No COD orders eligible for settlement selected.', 'warning');
      return;
    }
    const firstCourierId = eligible[0].courierId;
    if (eligible.some((s) => s.courierId !== firstCourierId)) {
      showToast('Select orders from only ONE courier per settlement batch.', 'error');
      return;
    }

    const courierObj = couriers.find((c) => c.id === firstCourierId);
    const defaultDest =
      courierObj?.defaultSettlementAccountId &&
      activeAccounts.some((a) => a.id === courierObj.defaultSettlementAccountId)
        ? courierObj.defaultSettlementAccountId
        : activeAccounts.find((a) => a.id === 'city_bank')?.id || activeAccounts[0]?.id || '';

    resetReceiptState();
    setSettleCourierId(firstCourierId);
    setSettleCourierName(eligible[0].courierName);
    setSettleDate(getDhakaIsoDate());
    setSettleAccountId(defaultDest);
    setSettleRefNo('');
    setSettleNote('');
    setSettleError(null);
    setSettleStep('form');
    setSettleRows(
      eligible.map((s) => ({
        orderId: s.order.id,
        invoiceLabel: s.invoiceLabel,
        customerName: s.order.customerName,
        sellingBrand: normalizeSubBrandCode(s.order.subBrand) || 'SAT',
        codAmount: s.codAmount,
        bookedCourierFee: s.bookedCourierFee,
        actualCourierFee: s.expectedCourierFee,
        actualReceived: Math.max(0, roundMoney2(s.codAmount - s.expectedCourierFee)),
      }))
    );
    setSettleOpen(true);
  };

  const settlePreviewCalc = useMemo(() => {
    const destAcc = activeAccounts.find((a) => a.id === settleAccountId);
    if (!destAcc || settleRows.length === 0) return null;
    try {
      const perOrder = settleRows.map((row) => {
        const res = buildCourierSettlementLines({
          codAmount: row.codAmount,
          bookedCourierFee: row.bookedCourierFee,
          actualCourierFee: row.actualCourierFee,
          actualReceived: row.actualReceived,
          destinationAccount: destAcc,
          orderLabel: row.invoiceLabel,
          courierName: settleCourierName || 'Courier',
        });
        return { row, res };
      });
      const totalReceived = roundMoney2(perOrder.reduce((s, x) => s + x.res.actualReceived, 0));
      const totalShortfall = roundMoney2(perOrder.reduce((s, x) => s + x.res.shortfallAmount, 0));
      const totalExcess = roundMoney2(perOrder.reduce((s, x) => s + x.res.excessAmount, 0));
      return { perOrder, totalReceived, totalShortfall, totalExcess, destAcc };
    } catch (err: any) {
      return { error: err?.message || 'Invalid amounts' };
    }
  }, [activeAccounts, settleAccountId, settleRows, settleCourierName]);

  const handleConfirmSettle = async () => {
    if (settleSubmitting || !settlePreviewCalc || 'error' in settlePreviewCalc) return;
    setSettleSubmitting(true);
    setSettleError(null);
    try {
      let resolvedReceiptUrl = receiptResult?.url || undefined;
      if (!resolvedReceiptUrl && receiptUploadState === 'uploading' && receiptPromiseRef.current) {
        try {
          const uploaded = await Promise.race([
            receiptPromiseRef.current,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
          ]);
          if (uploaded?.url) resolvedReceiptUrl = uploaded.url;
        } catch {
          // Non-fatal
        }
      }

      const res = await postCourierSettlementTransaction(
        {
          courierId: settleCourierId,
          courierName: settleCourierName,
          items: settleRows.map((r) => ({
            orderId: r.orderId,
            actualCourierFee: r.actualCourierFee,
            actualReceived: r.actualReceived,
          })),
          receivedDate: settleDate,
          destinationAccountId: settleAccountId,
          referenceNo: settleRefNo,
          note: settleNote,
          ...(resolvedReceiptUrl ? { receiptUrl: resolvedReceiptUrl } : {}),
        },
        user
      );

      if (resolvedReceiptUrl && res.ledgerIds.length > 0) {
        await Promise.allSettled(
          res.ledgerIds.map((lid) =>
            saveFinReceiptAttachment(
              {
                entryId: lid,
                url: resolvedReceiptUrl!,
                ...(receiptResult?.deleteUrl ? { deleteUrl: receiptResult.deleteUrl } : {}),
                ...(receiptResult?.thumbUrl ? { thumbUrl: receiptResult.thumbUrl } : {}),
                ...(receiptFileName ? { fileName: receiptFileName } : {}),
              },
              user
            )
          )
        );
      }

      showToast(
        `Settled ${res.settledCount + res.disputedCount} order(s) into ${settlePreviewCalc.destAcc.name}${
          res.disputedCount > 0 ? ` (${res.disputedCount} flagged Disputed)` : ''
        }.`,
        'success'
      );
      setSettleOpen(false);
      resetReceiptState();
      await loadWorkspace(true);
    } catch (err: any) {
      const msg = err?.message || 'Courier settlement failed.';
      setSettleError(msg);
      showToast(msg, 'error');
    } finally {
      setSettleSubmitting(false);
    }
  };

  // Resolve Dispute Handlers
  const openDisputeModal = (snap: OrderSettlementSnapshot) => {
    setDisputeTarget(snap);
    setDisputeMode('received_later');
    setDisputeRecvAmt(snap.shortfallAmount || 0);
    setDisputeDate(getDhakaIsoDate());
    const cObj = couriers.find((c) => c.id === snap.courierId);
    const defaultAcc =
      cObj?.defaultSettlementAccountId &&
      activeAccounts.some((a) => a.id === cObj.defaultSettlementAccountId)
        ? cObj.defaultSettlementAccountId
        : activeAccounts[0]?.id || '';
    setDisputeAccountId(defaultAcc);
    setDisputeRefNo('');
    setDisputeReason('');
    setDisputeError(null);
  };

  const disputePreviewLines = useMemo<FinLedgerLine[] | null>(() => {
    if (!disputeTarget) return null;
    try {
      if (disputeMode === 'received_later') {
        const acc = activeAccounts.find((a) => a.id === disputeAccountId);
        if (!acc) return null;
        return buildDisputeReceivedLaterLines({
          shortfallExpected: disputeTarget.shortfallAmount,
          receivedAmount: disputeRecvAmt || 0,
          destinationAccount: acc,
          orderLabel: disputeTarget.invoiceLabel,
          courierName: disputeTarget.courierName,
        }).lines;
      }
      return buildDisputeWriteOffLines({
        shortfallAmount: disputeTarget.shortfallAmount,
        orderLabel: disputeTarget.invoiceLabel,
        courierName: disputeTarget.courierName,
        reason: disputeReason || 'Pending reason',
      });
    } catch {
      return null;
    }
  }, [disputeTarget, disputeMode, disputeAccountId, disputeRecvAmt, disputeReason, activeAccounts]);

  const handleConfirmDispute = async () => {
    if (!disputeTarget || disputeSubmitting) return;
    setDisputeSubmitting(true);
    setDisputeError(null);
    try {
      if (disputeMode === 'received_later') {
        const amt = roundMoney2(disputeRecvAmt || 0);
        if (!(amt > 0)) throw new Error('Enter recovered amount greater than ৳0.00.');
        await postDisputeResolutionTransaction(
          {
            mode: 'received_later',
            orderId: disputeTarget.order.id,
            receivedAmount: amt,
            receivedDate: disputeDate,
            destinationAccountId: disputeAccountId,
            referenceNo: disputeRefNo,
          },
          user
        );
      } else {
        if (!disputeReason.trim()) throw new Error('A mandatory reason is required to write off shortfall.');
        await postDisputeResolutionTransaction(
          {
            mode: 'written_off',
            orderId: disputeTarget.order.id,
            date: disputeDate,
            reason: disputeReason.trim(),
          },
          user
        );
      }
      showToast('Courier dispute updated cleanly.', 'success');
      setDisputeTarget(null);
      await loadWorkspace(true);
    } catch (err: any) {
      setDisputeError(err?.message || 'Failed to resolve courier dispute.');
    } finally {
      setDisputeSubmitting(false);
    }
  };

  // Mark Returned Handlers
  const openReturnModal = (snap: OrderSettlementSnapshot) => {
    setReturnTarget(snap);
    setReturnDate(getDhakaIsoDate());
    setReturnOutcome('Returned to hub / customer did not accept');
    setReturnFee(0);
    setReturnPayAccId('');
    setReturnAllowOverdraft(false);
    setReturnOverdraftReason('');
    setReturnError(null);
  };

  const returnSelectedAccount = useMemo(
    () => activeAccounts.find((a) => a.id === returnPayAccId) || null,
    [activeAccounts, returnPayAccId]
  );
  const returnPredictedAfter = useMemo(() => {
    if (!returnSelectedAccount) return null;
    const feeVal = roundMoney2(returnFee || 0);
    if (!(feeVal > 0)) return roundMoney2(returnSelectedAccount.currentBalance);
    return roundMoney2(returnSelectedAccount.currentBalance - feeVal);
  }, [returnSelectedAccount, returnFee]);
  const returnWillOverdraft = returnPredictedAfter !== null && returnPredictedAfter < 0;

  const handleConfirmReturn = async () => {
    if (!returnTarget || returnSubmitting) return;
    if (!returnOutcome.trim()) {
      setReturnError('Return outcome description is required.');
      return;
    }
    if (returnWillOverdraft && !returnAllowOverdraft) {
      setReturnError(
        `Paying this fee makes ${returnSelectedAccount?.name} negative (${fmt(returnPredictedAfter || 0)}). Enable Super Admin override with a reason if intentional.`
      );
      return;
    }
    if (returnAllowOverdraft && !returnOverdraftReason.trim()) {
      setReturnError('Mandatory Super Admin overdraft override reason is required.');
      return;
    }
    setReturnSubmitting(true);
    setReturnError(null);
    try {
      const res = await postCourierReturnTransaction(
        {
          orderId: returnTarget.order.id,
          date: returnDate,
          outcome: returnOutcome.trim(),
          returnCourierFee: roundMoney2(returnFee || 0),
          paymentAccountId: returnPayAccId || undefined,
          overdraftOverrideReason: returnAllowOverdraft
            ? returnOverdraftReason.trim()
            : undefined,
        },
        user
      );
      showToast(
        `Order marked Returned.${res.reversedSale ? ' Revenue/COGS reversed idempotently.' : ''}${
          res.postedReturnFee ? ' Return courier cost recorded.' : ''
        }`,
        'success'
      );
      setReturnTarget(null);
      await loadWorkspace(true);
    } catch (err: any) {
      setReturnError(err?.message || 'Failed to record courier return.');
    } finally {
      setReturnSubmitting(false);
    }
  };

  // Pay Payable / Pay Prepaid Order Fee Handlers
  const openPayPayableModal = () => {
    setPayBalanceMode('pay_payable');
    setPayTargetSnapshot(null);
    setPayCourierName(externalCouriers[0]?.name || 'Carrybee');
    setPayAmount(courierPayableNet > 0 ? courierPayableNet : 0);
    setPayDate(getDhakaIsoDate());
    setPayAccountId(activeAccounts.find((a) => a.id === 'city_bank')?.id || activeAccounts[0]?.id || '');
    setPayRefNo('');
    setPayNote('');
    setPayAllowOverdraft(false);
    setPayOverdraftReason('');
    setPayError(null);
    setPayBalanceOpen(true);
  };

  const openPayPrepaidFeeModal = (snap: OrderSettlementSnapshot) => {
    setPayBalanceMode('pay_prepaid_order_fee');
    setPayTargetSnapshot(snap);
    setPayCourierName(snap.courierName);
    setPayAmount(snap.expectedCourierFee || 0);
    setPayDate(getDhakaIsoDate());
    setPayAccountId(activeAccounts.find((a) => a.id === 'city_bank')?.id || activeAccounts[0]?.id || '');
    setPayRefNo('');
    setPayNote('');
    setPayAllowOverdraft(false);
    setPayOverdraftReason('');
    setPayError(null);
    setPayBalanceOpen(true);
  };

  const paySelectedAccount = useMemo(
    () => activeAccounts.find((a) => a.id === payAccountId) || null,
    [activeAccounts, payAccountId]
  );
  const payPredictedAfter = useMemo(() => {
    if (!paySelectedAccount) return null;
    return roundMoney2(paySelectedAccount.currentBalance - roundMoney2(payAmount || 0));
  }, [paySelectedAccount, payAmount]);
  const payWillOverdraft = payPredictedAfter !== null && payPredictedAfter < 0;

  const handleConfirmPayBalance = async () => {
    if (paySubmitting) return;
    const amt = roundMoney2(payAmount || 0);
    if (!(amt > 0)) {
      setPayError('Payment amount must be greater than zero.');
      return;
    }
    if (payWillOverdraft && !payAllowOverdraft) {
      setPayError(
        `This payment makes ${paySelectedAccount?.name} negative (${fmt(payPredictedAfter || 0)}). Enable Super Admin override with a reason if intentional.`
      );
      return;
    }
    if (payAllowOverdraft && !payOverdraftReason.trim()) {
      setPayError('Mandatory Super Admin overdraft override reason is required.');
      return;
    }
    setPaySubmitting(true);
    setPayError(null);
    try {
      const override = payAllowOverdraft ? payOverdraftReason.trim() : undefined;
      if (payBalanceMode === 'pay_payable') {
        await postPayCourierBalanceTransaction(
          {
            mode: 'pay_payable',
            courierName: payCourierName,
            amount: amt,
            paymentAccountId: payAccountId,
            date: payDate,
            referenceNo: payRefNo,
            note: payNote,
            overdraftOverrideReason: override,
          },
          user
        );
        showToast(`Paid ${fmt(amt)} payable to ${payCourierName}.`, 'success');
      } else if (payTargetSnapshot) {
        await postPayCourierBalanceTransaction(
          {
            mode: 'pay_prepaid_order_fee',
            orderId: payTargetSnapshot.order.id,
            courierName: payTargetSnapshot.courierName,
            deliveryChargeBilled: payTargetSnapshot.deliveryChargeBilled,
            actualFeePaid: amt,
            paymentAccountId: payAccountId,
            date: payDate,
            referenceNo: payRefNo,
            overdraftOverrideReason: override,
          },
          user
        );
        showToast(`Paid courier fee ${fmt(amt)} for ${payTargetSnapshot.invoiceLabel}.`, 'success');
      }
      setPayBalanceOpen(false);
      await loadWorkspace(true);
    } catch (err: any) {
      setPayError(err?.message || 'Courier payment failed.');
    } finally {
      setPaySubmitting(false);
    }
  };

  // Reverse Settlement
  const handleConfirmReverse = async () => {
    if (!reverseTarget || reverseSubmitting) return;
    if (!reverseTarget.order.courierSettlementLedgerId) {
      setReverseError('No settlement ledger ID stored on this order.');
      return;
    }
    if (!reverseReason.trim()) {
      setReverseError('Mandatory reason is required to reverse a settlement.');
      return;
    }
    if (reverseAllowOverdraft && !reverseOverdraftReason.trim()) {
      setReverseError('Enter a Super Admin overdraft override reason.');
      return;
    }
    setReverseSubmitting(true);
    setReverseError(null);
    try {
      await reverseCourierSettlementTransaction(
        {
          ledgerEntryId: reverseTarget.order.courierSettlementLedgerId,
          orderId: reverseTarget.order.id,
          reason: reverseReason.trim(),
          overdraftOverrideReason: reverseAllowOverdraft
            ? reverseOverdraftReason.trim()
            : undefined,
        },
        user
      );
      showToast(`Reversed settlement for ${reverseTarget.invoiceLabel}.`, 'success');
      setReverseTarget(null);
      setReverseReason('');
      setReverseAllowOverdraft(false);
      setReverseOverdraftReason('');
      await loadWorkspace(true);
    } catch (err: any) {
      setReverseError(err?.message || 'Failed to reverse settlement.');
    } finally {
      setReverseSubmitting(false);
    }
  };

  const statusBadge = (status: OrderCourierSettlementStatus, isOverdue: boolean, ageDays: number) => {
    switch (status) {
      case 'settled':
        return <Badge variant="success" size="xs">Settled</Badge>;
      case 'disputed':
        return (
          <Badge variant="danger" size="xs">
            Disputed · {formatDigits(ageDays, numFmt)}d
          </Badge>
        );
      case 'returned':
        return <Badge variant="neutral" size="xs">Returned</Badge>;
      case 'delivered_unsettled':
        return (
          <Badge variant={isOverdue ? 'danger' : 'warning'} size="xs">
            {isOverdue ? 'Overdue' : 'Awaiting'} · {formatDigits(ageDays, numFmt)}d
          </Badge>
        );
      default:
        return (
          <Badge variant="info" size="xs">
            With Courier · {formatDigits(ageDays, numFmt)}d
          </Badge>
        );
    }
  };

  return (
    <div className="space-y-4">
      <FinanceHeaderBar
        activeTab="fin_courier"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadWorkspace(true)}
        numberFormat={numFmt}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Overdue Alert Banner + Own Delivery Clarity Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 px-4 py-2.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md text-xs">
        <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
          <Truck size={14} className="text-[#D4AF37] shrink-0" />
          <span>
            External Couriers only (<strong className="text-slate-900 dark:text-white">Carrybee · Steadfast · Paperfly</strong>).{' '}
            <button
              type="button"
              onClick={() => onNavigate('fin_customer_due')}
              className="underline decoration-dotted text-amber-700 dark:text-[#E2C255] font-semibold hover:opacity-80 cursor-pointer"
            >
              Sky Express (Own delivery) tracks in Customer Due
            </button>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {totalOverdueCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold">
              <ShieldAlert size={13} />
              <span>
                {formatDigits(totalOverdueCount, numFmt)} overdue (&gt;{formatDigits(thresholdDays, numFmt)}d)
              </span>
            </span>
          )}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => onNavigate('fin_settings')}
          >
            Alert Threshold: {formatDigits(thresholdDays, numFmt)}d
          </Button>
        </div>
      </div>

      {/* Aggregate COA Balances Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card padding="sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Courier Receivable (1300)
            </span>
            <Badge variant="gold" size="xs">COD Asset</Badge>
          </div>
          <div className="mt-1 text-lg font-mono font-bold text-slate-900 dark:text-white">
            {fmt(courierReceivableNet)}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Net unsettled &amp; disputed COD owed by couriers
          </p>
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Courier Payable (2300)
            </span>
            <Button
              variant="outline"
              size="xs"
              onClick={openPayPayableModal}
              leftIcon={<Wallet size={11} />}
            >
              Pay Payable
            </Button>
          </div>
          <div className="mt-1 text-lg font-mono font-bold text-slate-900 dark:text-white">
            {fmt(courierPayableNet)}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Fees/returns or overpayments owed back to couriers
          </p>
        </Card>

        <Card padding="sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Delivery Charges Held (2150)
            </span>
            <Badge variant="neutral" size="xs">Prepaid Pool</Badge>
          </div>
          <div className="mt-1 text-lg font-mono font-bold text-slate-900 dark:text-white">
            {fmt(deliveryHeldNet)}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Billed delivery held pending prepaid courier fee payout
          </p>
        </Card>
      </div>

      {/* Per-Courier Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {courierSummaryCards.map((c) => (
          <button
            key={c.courier.id}
            type="button"
            onClick={() =>
              setCourierFilter((prev) => (prev === c.courier.id ? 'all' : c.courier.id))
            }
            className={`text-left rounded-2xl border p-3.5 transition-all cursor-pointer backdrop-blur-md ${
              c.isOverdue
                ? 'border-rose-300 dark:border-rose-800/80 bg-rose-50/40 dark:bg-rose-950/25'
                : courierFilter === c.courier.id
                ? 'border-[#D4AF37] bg-amber-50/50 dark:bg-[#D4AF37]/10'
                : 'border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  {c.courier.name}
                </span>
                {c.isOverdue && (
                  <Badge variant="danger" size="xs">
                    Oldest {formatDigits(c.oldestUnsettledAge, numFmt)}d
                  </Badge>
                )}
              </div>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {formatDigits(c.unsettledCount, numFmt)} unsettled
              </span>
            </div>

            <div className="mt-2 flex items-baseline justify-between gap-2">
              <span className="text-base font-mono font-bold text-slate-900 dark:text-white">
                {fmt(c.receivable)}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Clock size={11} />
                <span>
                  {c.unsettledCount > 0
                    ? `Oldest ${formatDigits(c.oldestUnsettledAge, numFmt)}d`
                    : `${formatDigits(c.inTransitCount, numFmt)} in transit`}
                </span>
              </span>
            </div>
          </button>
        ))}
      </div>

      {/* Filters & Batch Settle Bar */}
      <Card padding="sm">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Courier Filter */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCourierFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  courierFilter === 'all'
                    ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                All External
              </button>
              {externalCouriers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCourierFilter(c.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    courierFilter === c.id
                      ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedSnapshots.length > 0 && (
                <Button
                  variant="primary"
                  size="xs"
                  onClick={() => openSettleModalForSnapshots(selectedSnapshots)}
                  leftIcon={<Layers size={12} />}
                >
                  Batch Settle ({formatDigits(selectedSnapshots.length, numFmt)})
                </Button>
              )}

              <select
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                aria-label="Filter by selling brand"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs text-slate-900 dark:text-white"
              >
                <option value="ALL">All Brands</option>
                {sellingSubBrands.map((sb) => (
                  <option key={sb.shortCode} value={sb.shortCode}>
                    {sb.name} ({sb.shortCode})
                  </option>
                ))}
              </select>

              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Invoice, customer, ref..."
                  className="pl-7 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white w-44 sm:w-52"
                />
              </div>
            </div>
          </div>

          {/* Status Filter Pills */}
          <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 dark:border-slate-800 pt-2">
            {(
              [
                ['all', 'All'],
                ['with_courier', 'With courier'],
                ['delivered_unsettled', 'Delivered awaiting settlement'],
                ['settled', 'Settled'],
                ['returned', 'Returned'],
                ['disputed', 'Disputed'],
              ] as Array<[StatusFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                  statusFilter === key
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950'
                    : 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Main Settlements Table */}
      <Card padding="none">
        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 size={16} className="animate-spin text-[#D4AF37]" />
            <span>Loading external courier shipments...</span>
          </div>
        ) : pagedSnapshots.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Truck size={26} className="text-slate-400" />}
              title="No matching courier orders"
              description="Adjust courier, status, brand, or search filters to view external courier shipments."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 w-8"></th>
                  <th className="py-2.5 px-3">Invoice / Brand</th>
                  <th className="py-2.5 px-3">Customer / Courier</th>
                  <th className="py-2.5 px-3">Date &amp; Status</th>
                  <th className="py-2.5 px-3 text-right">Inv Total</th>
                  <th className="py-2.5 px-3 text-right">COD Amt</th>
                  <th className="py-2.5 px-3 text-right">Del Billed</th>
                  <th className="py-2.5 px-3 text-right">Exp Fee</th>
                  <th className="py-2.5 px-3 text-right">Exp Remit</th>
                  <th className="py-2.5 px-3 text-right">Received</th>
                  <th className="py-2.5 px-3 text-right">Diff</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {pagedSnapshots.map((snap) => {
                  const brandMeta = formatBrandBadgeMeta(snap.order.subBrand, subBrands, companySettings);
                  const canBatch =
                    snap.settlementStatus === 'delivered_unsettled' && snap.codAmount > 0;
                  const checked = selectedOrderIds.has(snap.order.id);
                  const disabledBatch =
                    !canBatch ||
                    (activeBatchCourierId !== null && activeBatchCourierId !== snap.courierId);
                  const settlementLedgerId = snap.order.courierSettlementLedgerId || '';

                  return (
                    <tr
                      key={snap.order.id}
                      className={`transition-colors ${
                        snap.isOverdue
                          ? 'bg-rose-50/50 dark:bg-rose-950/20 hover:bg-rose-50/80 dark:hover:bg-rose-950/35'
                          : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2.5 px-3 align-top">
                        <input
                          type="checkbox"
                          disabled={disabledBatch}
                          checked={checked}
                          onChange={() => toggleSelectOrder(snap)}
                          aria-label={`Select ${snap.invoiceLabel}`}
                          className="mt-0.5 w-3.5 h-3.5 rounded border-slate-300 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                        />
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-col gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenOrder?.(snap.order.id)}
                            className="inline-flex items-center gap-1 font-mono font-bold text-slate-900 dark:text-white hover:text-[#D4AF37] text-left cursor-pointer"
                          >
                            <span>{snap.invoiceLabel}</span>
                            {onOpenOrder && <ExternalLink size={10} className="opacity-60" />}
                          </button>
                          <span
                            style={brandMeta.badgeStyle}
                            className="inline-flex w-fit items-center px-1.5 py-0.5 rounded border text-[10px] font-bold"
                          >
                            {brandMeta.shortLabel}
                          </span>
                        </div>
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {snap.order.customerName}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {snap.courierName}
                          {snap.order.courierSettlementRef
                            ? ` · Ref ${snap.order.courierSettlementRef}`
                            : ''}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 mb-1">
                          {formatFinDateLabel(snap.relevantIsoDate, numFmt)}
                        </div>
                        {statusBadge(snap.settlementStatus, snap.isOverdue, snap.ageDays)}
                      </td>

                      <td className="py-2.5 px-3 align-top text-right font-mono text-slate-800 dark:text-slate-200">
                        {fmt(snap.invoiceTotal)}
                      </td>
                      <td className="py-2.5 px-3 align-top text-right font-mono font-semibold text-slate-900 dark:text-white">
                        {fmt(snap.codAmount)}
                      </td>
                      <td className="py-2.5 px-3 align-top text-right font-mono text-slate-600 dark:text-slate-300">
                        {fmt(snap.deliveryChargeBilled)}
                      </td>
                      <td className="py-2.5 px-3 align-top text-right font-mono text-slate-600 dark:text-slate-300">
                        {fmt(snap.expectedCourierFee)}
                      </td>
                      <td className="py-2.5 px-3 align-top text-right font-mono font-semibold text-slate-900 dark:text-white">
                        {fmt(snap.expectedRemit)}
                      </td>
                      <td className="py-2.5 px-3 align-top text-right font-mono text-emerald-700 dark:text-emerald-400">
                        {snap.receivedAmount > 0 ? fmt(snap.receivedAmount) : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-3 align-top text-right font-mono font-semibold ${
                          snap.difference < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : snap.difference > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {snap.settlementStatus === 'settled' || snap.settlementStatus === 'disputed'
                          ? snap.difference === 0
                            ? fmt(0)
                            : formatBDTAmount(snap.difference, numFmt, { showPlus: true })
                          : '—'}
                      </td>

                      <td className="py-2.5 px-3 align-top text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1">
                          {(snap.settlementStatus === 'delivered_unsettled' ||
                            snap.settlementStatus === 'with_courier') && (
                            <>
                              {snap.codAmount > 0 ? (
                                <Button
                                  variant="primary"
                                  size="xs"
                                  onClick={() => openSettleModalForSnapshots([snap])}
                                >
                                  Settle
                                </Button>
                              ) : !snap.isOwnDelivery &&
                                !(snap.order.courierFeePaid && snap.order.courierFeePaid > 0) ? (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => openPayPrepaidFeeModal(snap)}
                                >
                                  Pay Fee
                                </Button>
                              ) : null}
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => openReturnModal(snap)}
                              >
                                Returned
                              </Button>
                            </>
                          )}

                          {snap.settlementStatus === 'disputed' && (
                            <Button
                              variant="danger"
                              size="xs"
                              onClick={() => openDisputeModal(snap)}
                            >
                              Resolve Dispute
                            </Button>
                          )}

                          {(snap.settlementStatus === 'settled' || snap.settlementStatus === 'disputed') &&
                            settlementLedgerId && (
                              <>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  isLoading={loadingReceiptId === settlementLedgerId}
                                  onClick={() => void handleOpenLazyReceipt(settlementLedgerId)}
                                  leftIcon={<FileImage size={11} />}
                                >
                                  Receipt
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => {
                                    setReverseTarget(snap);
                                    setReverseReason('');
                                    setReverseAllowOverdraft(false);
                                    setReverseOverdraftReason('');
                                    setReverseError(null);
                                  }}
                                  leftIcon={<RotateCcw size={11} />}
                                >
                                  Reverse
                                </Button>
                              </>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {(filteredSnapshots.length > PAGE_SIZE || hasMore) && (
          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span>
              Page {formatDigits(pageIndex + 1, numFmt)} of {formatDigits(totalPages, numFmt)} (
              {formatDigits(filteredSnapshots.length, numFmt)} orders
              {hasMore ? ' · More in Firestore' : ''})
            </span>
            <div className="flex items-center gap-1.5">
              {hasMore && (
                <Button
                  variant="secondary"
                  size="xs"
                  isLoading={loadingMore}
                  onClick={() => void handleLoadMoreOrders()}
                >
                  Load More (+{PAGE_SIZE})
                </Button>
              )}
              <Button
                variant="outline"
                size="xs"
                disabled={pageIndex <= 0}
                onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                leftIcon={<ChevronLeft size={12} />}
              >
                Prev
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={pageIndex + 1 >= totalPages}
                onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
                rightIcon={<ChevronRight size={12} />}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Settle Single / Batch Modal with Double-Entry Preview */}
      <Modal
        isOpen={settleOpen}
        onClose={() => !settleSubmitting && setSettleOpen(false)}
        title={`Settle ${settleCourierName} COD (${formatDigits(settleRows.length, numFmt)} order${
          settleRows.length > 1 ? 's' : ''
        })`}
        subtitle="Preview exact double-entry lines before confirming into fin_ledger."
        size="lg"
      >
        <div className="space-y-4 text-xs">
          {settleError && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span>{settleError}</span>
            </div>
          )}

          {settleStep === 'form' ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Received Date
                  </label>
                  <input
                    type="date"
                    value={settleDate}
                    onChange={(e) => setSettleDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Destination Account
                  </label>
                  <select
                    value={settleAccountId}
                    onChange={(e) => setSettleAccountId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — NEGATIVE' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Statement Ref No
                  </label>
                  <input
                    type="text"
                    value={settleRefNo}
                    onChange={(e) => setSettleRefNo(e.target.value)}
                    placeholder="e.g. CB-STMT-1042"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto max-h-64">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 text-[10px] uppercase font-bold text-slate-500">
                    <tr>
                      <th className="py-2 px-2.5">Order / Customer</th>
                      <th className="py-2 px-2.5 text-right">COD</th>
                      <th className="py-2 px-2.5 text-right">Actual Fee</th>
                      <th className="py-2 px-2.5 text-right">Exp Remit</th>
                      <th className="py-2 px-2.5 text-right">Actual Received</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {settleRows.map((r, idx) => {
                      const expRemit = Math.max(0, roundMoney2(r.codAmount - r.actualCourierFee));
                      return (
                        <tr key={r.orderId}>
                          <td className="py-2 px-2.5">
                            <div className="font-mono font-bold text-slate-900 dark:text-white">
                              {r.invoiceLabel}
                            </div>
                            <div className="text-[11px] text-slate-500">{r.customerName}</div>
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono">{fmt(r.codAmount)}</td>
                          <td className="py-2 px-2.5 w-28">
                            <NumberInput
                              value={r.actualCourierFee}
                              format={numFmt}
                              onChange={(val) =>
                                setSettleRows((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? { ...item, actualCourierFee: Math.max(0, Number(val || 0)) }
                                      : item
                                  )
                                )
                              }
                            />
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono font-semibold">
                            {fmt(expRemit)}
                          </td>
                          <td className="py-2 px-2.5 w-32">
                            <NumberInput
                              value={r.actualReceived}
                              format={numFmt}
                              onChange={(val) =>
                                setSettleRows((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? { ...item, actualReceived: Math.max(0, Number(val || 0)) }
                                      : item
                                  )
                                )
                              }
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Note (optional)
                  </label>
                  <input
                    type="text"
                    value={settleNote}
                    onChange={(e) => setSettleNote(e.target.value)}
                    placeholder="Optional payout remark..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Courier Statement Photo (optional)
                  </label>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 cursor-pointer text-xs font-semibold">
                      <Upload size={12} />
                      <span>Upload Photo</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleReceiptFileChange}
                        className="hidden"
                      />
                    </label>
                    {receiptUploadState === 'uploading' && (
                      <span className="text-[11px] text-amber-600 font-mono">
                        Uploading {receiptUploadPct}%...
                      </span>
                    )}
                    {receiptUploadState === 'ready' && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 font-semibold">
                        <CheckCircle2 size={12} /> Ready
                      </span>
                    )}
                    {receiptFileName && (
                      <button
                        type="button"
                        onClick={resetReceiptState}
                        className="text-slate-400 hover:text-rose-500"
                        title="Remove photo"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
                <Button variant="ghost" size="sm" onClick={() => setSettleOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!settlePreviewCalc || 'error' in settlePreviewCalc}
                  onClick={() => setSettleStep('preview')}
                >
                  Preview Double-Entry
                </Button>
              </div>
            </>
          ) : (
            settlePreviewCalc &&
            !('error' in settlePreviewCalc) && (
              <>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      Destination: {settlePreviewCalc.destAcc.name}
                    </span>
                    <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      Total Received: {fmt(settlePreviewCalc.totalReceived)}
                    </span>
                  </div>
                  {settlePreviewCalc.totalShortfall > 0 && (
                    <div className="flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-semibold">
                      <AlertTriangle size={13} />
                      <span>
                        Shortfall {fmt(settlePreviewCalc.totalShortfall)} remains in Courier Receivable (1300) and flags order(s) Disputed.
                      </span>
                    </div>
                  )}
                  {settlePreviewCalc.totalExcess > 0 && (
                    <div className="flex items-center gap-1.5 text-amber-700 dark:text-[#E2C255] font-semibold">
                      <ShieldCheck size={13} />
                      <span>
                        Excess {fmt(settlePreviewCalc.totalExcess)} credits Courier Payable (2300).
                      </span>
                    </div>
                  )}
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto max-h-60">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-[10px] uppercase font-bold text-slate-500">
                      <tr>
                        <th className="py-2 px-2.5">Order / COA Line</th>
                        <th className="py-2 px-2.5 text-right">Debit</th>
                        <th className="py-2 px-2.5 text-right">Credit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                      {settlePreviewCalc.perOrder.flatMap(({ row, res }) =>
                        res.lines.map((line, lIdx) => (
                          <tr key={`${row.orderId}-${lIdx}`}>
                            <td className="py-1.5 px-2.5 font-sans">
                              <span className="font-mono font-bold mr-1.5">{line.coaCode}</span>
                              <span className="text-slate-800 dark:text-slate-200">{line.coaName}</span>
                              <span className="text-[11px] text-slate-500 ml-1.5">
                                ({row.invoiceLabel})
                              </span>
                            </td>
                            <td className="py-1.5 px-2.5 text-right">
                              {line.debit > 0 ? fmt(line.debit) : '—'}
                            </td>
                            <td className="py-1.5 px-2.5 text-right">
                              {line.credit > 0 ? fmt(line.credit) : '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="pt-2 flex justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={settleSubmitting}
                    onClick={() => setSettleStep('form')}
                  >
                    Back
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={settleSubmitting}
                    onClick={() => void handleConfirmSettle()}
                  >
                    Confirm &amp; Post Settlement
                  </Button>
                </div>
              </>
            )
          )}
        </div>
      </Modal>

      {/* Resolve Dispute Modal */}
      <Modal
        isOpen={Boolean(disputeTarget)}
        onClose={() => !disputeSubmitting && setDisputeTarget(null)}
        title={`Resolve Dispute · ${disputeTarget?.invoiceLabel || ''}`}
        subtitle={`Open disputed shortfall: ${fmt(disputeTarget?.shortfallAmount || 0)} (${
          disputeTarget?.courierName || ''
        })`}
        size="md"
      >
        <div className="space-y-4 text-xs">
          {disputeError && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
              {disputeError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDisputeMode('received_later')}
              className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer ${
                disputeMode === 'received_later'
                  ? 'border-[#D4AF37] bg-amber-50/70 dark:bg-[#D4AF37]/15 text-slate-900 dark:text-white'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500'
              }`}
            >
              Received Later
            </button>
            <button
              type="button"
              onClick={() => setDisputeMode('written_off')}
              className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer ${
                disputeMode === 'written_off'
                  ? 'border-rose-400 bg-rose-50/70 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500'
              }`}
            >
              Write Off (Loss 6450)
            </button>
          </div>

          {disputeMode === 'received_later' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Recovered Amount
                </label>
                <NumberInput value={disputeRecvAmt} format={numFmt} onChange={setDisputeRecvAmt} />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Received Date
                </label>
                <input
                  type="date"
                  value={disputeDate}
                  onChange={(e) => setDisputeDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Destination Account
                </label>
                <select
                  value={disputeAccountId}
                  onChange={(e) => setDisputeAccountId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                >
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — NEGATIVE' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Reference No
                </label>
                <input
                  type="text"
                  value={disputeRefNo}
                  onChange={(e) => setDisputeRefNo(e.target.value)}
                  placeholder="Optional ref..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Write-Off Date
                </label>
                <input
                  type="date"
                  value={disputeDate}
                  onChange={(e) => setDisputeDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Mandatory Reason (Loss: Courier shortfall 6450)
                </label>
                <textarea
                  rows={2}
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  placeholder="Explain why courier shortfall cannot be recovered..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          )}

          {disputePreviewLines && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 bg-slate-50/70 dark:bg-slate-950/60 space-y-1">
              <div className="text-[10px] font-bold uppercase text-slate-500">Ledger Preview</div>
              {disputePreviewLines.map((l, i) => (
                <div key={i} className="flex justify-between font-mono text-[11px]">
                  <span>
                    {l.coaCode} · {l.coaName}
                  </span>
                  <span>
                    {l.debit > 0 ? `Dr ${fmt(l.debit)}` : `Cr ${fmt(l.credit)}`}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setDisputeTarget(null)}>
              Cancel
            </Button>
            <Button
              variant={disputeMode === 'written_off' ? 'danger' : 'primary'}
              size="sm"
              isLoading={disputeSubmitting}
              onClick={() => void handleConfirmDispute()}
            >
              Confirm Resolution
            </Button>
          </div>
        </div>
      </Modal>

      {/* Mark Returned Modal */}
      <Modal
        isOpen={Boolean(returnTarget)}
        onClose={() => !returnSubmitting && setReturnTarget(null)}
        title={`Mark Courier Return · ${returnTarget?.invoiceLabel || ''}`}
        subtitle="Reverses recognized sale & COGS idempotently (never modifies product stock)."
        size="md"
      >
        <div className="space-y-3 text-xs">
          {returnError && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
              {returnError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Return Date
              </label>
              <input
                type="date"
                value={returnDate}
                onChange={(e) => setReturnDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Return Courier Fee (5260)
              </label>
              <NumberInput value={returnFee} format={numFmt} onChange={setReturnFee} />
            </div>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Fee Paid From (if &gt; ৳0)
            </label>
            <select
              value={returnPayAccId}
              onChange={(e) => setReturnPayAccId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="">Courier Payable (2300) — Unpaid Liability</option>
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  Paid now from: {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — NEGATIVE' : ''}
                </option>
              ))}
            </select>
          </div>

          {returnWillOverdraft && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
              <div className="font-bold text-rose-800 dark:text-rose-300">
                Overdraft Warning: {returnSelectedAccount?.name} will become{' '}
                {fmt(returnPredictedAfter || 0)}.
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={returnAllowOverdraft}
                  onChange={(e) => setReturnAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin Overdraft Override (logs audit entry)</span>
              </label>
              {returnAllowOverdraft && (
                <input
                  type="text"
                  value={returnOverdraftReason}
                  onChange={(e) => setReturnOverdraftReason(e.target.value)}
                  placeholder="Mandatory reason for negative balance override..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                />
              )}
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Return Outcome (required)
            </label>
            <input
              type="text"
              value={returnOutcome}
              onChange={(e) => setReturnOutcome(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setReturnTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              isLoading={returnSubmitting}
              onClick={() => void handleConfirmReturn()}
            >
              Confirm Returned
            </Button>
          </div>
        </div>
      </Modal>

      {/* Pay Courier Payable / Prepaid Order Fee Modal */}
      <Modal
        isOpen={payBalanceOpen}
        onClose={() => !paySubmitting && setPayBalanceOpen(false)}
        title={
          payBalanceMode === 'pay_payable'
            ? 'Pay Courier Payable (2300)'
            : `Pay Courier Fee · ${payTargetSnapshot?.invoiceLabel || ''}`
        }
        subtitle={
          payBalanceMode === 'pay_payable'
            ? 'Clear payable owed to an external courier.'
            : `Clears Delivery Charges Held (2150: ${fmt(
                payTargetSnapshot?.deliveryChargeBilled || 0
              )}) and books Delivery Margin.`
        }
        size="md"
      >
        <div className="space-y-3 text-xs">
          {payError && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
              {payError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Courier
              </label>
              {payBalanceMode === 'pay_payable' ? (
                <select
                  value={payCourierName}
                  onChange={(e) => setPayCourierName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                >
                  {externalCouriers.map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 font-semibold">
                  {payCourierName}
                </div>
              )}
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Payment Date
              </label>
              <input
                type="date"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Amount Paid
              </label>
              <NumberInput value={payAmount} format={numFmt} onChange={setPayAmount} />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Pay From Account
              </label>
              <select
                value={payAccountId}
                onChange={(e) => setPayAccountId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                {activeAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — NEGATIVE' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {payWillOverdraft && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
              <div className="font-bold text-rose-800 dark:text-rose-300">
                Overdraft Warning: {paySelectedAccount?.name} will become{' '}
                {fmt(payPredictedAfter || 0)}.
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={payAllowOverdraft}
                  onChange={(e) => setPayAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin Overdraft Override (logs audit entry)</span>
              </label>
              {payAllowOverdraft && (
                <input
                  type="text"
                  value={payOverdraftReason}
                  onChange={(e) => setPayOverdraftReason(e.target.value)}
                  placeholder="Mandatory reason for negative balance override..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                />
              )}
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Reference / Bill No
            </label>
            <input
              type="text"
              value={payRefNo}
              onChange={(e) => setPayRefNo(e.target.value)}
              placeholder="Optional reference..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
          </div>

          {payBalanceMode === 'pay_payable' && activeAccounts.some((a) => a.id === payAccountId) && (
            <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px]">
              {(() => {
                try {
                  const acc = activeAccounts.find((a) => a.id === payAccountId)!;
                  const lines = buildPayCourierPayableLines({
                    amount: payAmount || 0,
                    paymentAccount: acc,
                    courierName: payCourierName,
                  });
                  return lines.map((l, i) => (
                    <div key={i} className="flex justify-between">
                      <span>
                        {l.coaCode} · {l.coaName}
                      </span>
                      <span>{l.debit > 0 ? `Dr ${fmt(l.debit)}` : `Cr ${fmt(l.credit)}`}</span>
                    </div>
                  ));
                } catch {
                  return 'Enter amount > ৳0.00 to preview entry.';
                }
              })()}
            </div>
          )}

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setPayBalanceOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={paySubmitting}
              onClick={() => void handleConfirmPayBalance()}
            >
              Confirm Payment
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reverse Settlement Modal */}
      <Modal
        isOpen={Boolean(reverseTarget)}
        onClose={() => !reverseSubmitting && setReverseTarget(null)}
        title={`Reverse Settlement · ${reverseTarget?.invoiceLabel || ''}`}
        subtitle="Appends a balanced reversal voucher and resets order settlement status."
        size="sm"
      >
        <div className="space-y-3 text-xs">
          {reverseError && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
              {reverseError}
            </div>
          )}
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Mandatory Reversal Reason
            </label>
            <textarea
              rows={2}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Reason for reversing this courier settlement..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
            <label className="inline-flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={reverseAllowOverdraft}
                onChange={(e) => setReverseAllowOverdraft(e.target.checked)}
                className="rounded border-slate-400"
              />
              <span>Allow Super Admin negative balance override if destination balance drops below ৳0</span>
            </label>
            {reverseAllowOverdraft && (
              <input
                type="text"
                value={reverseOverdraftReason}
                onChange={(e) => setReverseOverdraftReason(e.target.value)}
                placeholder="Mandatory overdraft override reason..."
                className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              />
            )}
          </div>
          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setReverseTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              isLoading={reverseSubmitting}
              onClick={() => void handleConfirmReverse()}
            >
              Confirm Reversal
            </Button>
          </div>
        </div>
      </Modal>

      <FinReceiptModal entry={receiptModalEntry} onClose={() => setReceiptModalEntry(null)} />
    </div>
  );
};

export default FinanceCourierSettlementView;
