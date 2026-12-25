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
import { getImageUrl } from '../../utils/imgUrl';
import { uploadImage, validateImageUploadFile } from '../../utils/mediaUpload';
import { formatBrandBadgeMeta, getSellingSubBrands, normalizeSubBrandCode } from '../../utils/subBrands';
import { Badge, Button, EmptyState, Modal, useToast } from '../../design-system';
import { FinanceHeaderBar } from './FinanceHeaderBar';
import { FinReceiptModal } from './FinReceiptModal';
import { NumberInput } from './NumberInput';
import { AnimatedMoney, formatCountDisplay } from './finUiKit';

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
  const [receiptResult, setReceiptResult] = useState<string | null>(null);
  const receiptPromiseRef = useRef<Promise<string> | null>(null);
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
  const [returnOutcome, setReturnOutcome] = useState('গ্রাহক পাওয়া যায়নি / গুদামে ফেরত এসেছে');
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
        const msg = err?.message || 'কুরিয়ার সেটেলমেন্ট তথ্য লোড করা যায়নি।';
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
      showToast(err?.message || 'আরো কুরিয়ার অর্ডার লোড করা যায়নি।', 'error');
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
        showToast('এই নিষ্পত্তির লেজার এন্ট্রি পাওয়া যায়নি।', 'warning');
        return;
      }
      setReceiptModalEntry(entry);
    } catch (err: any) {
      showToast(err?.message || 'রসিদ লোড করা যায়নি।', 'error');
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

  const externalSnapshots = useMemo(() => {
    return orders
      .map((o) => computeOrderSettlementSnapshot(o, couriers, thresholdDays, todayIso))
      .filter((snap) => !snap.isOwnDelivery);
  }, [orders, couriers, thresholdDays, todayIso]);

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
        showToast('একসাথে নিষ্পত্তির জন্য একটি কুরিয়ারের অর্ডার নির্বাচন করুন।', 'warning');
        return prev;
      }
      if (next.size >= 20) {
        showToast('একবারে সর্বোচ্চ ২০টি অর্ডার নিষ্পত্তি করা যাবে।', 'warning');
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
    const uploadPromise = uploadImage(file, '/receipts', {
      signal: ac.signal,
      onProgress: (pct) => setReceiptUploadPct(pct),
    });
    receiptPromiseRef.current = uploadPromise;

    uploadPromise
      .then((url) => {
        if (ac.signal.aborted) return;
        setReceiptResult(url);
        setReceiptUploadState('ready');
        setReceiptUploadPct(100);
      })
      .catch((uploadErr: any) => {
        if (ac.signal.aborted) return;
        setReceiptUploadState('error');
        showToast(
          `রসিদের ছবি আপলোড হয়নি (${uploadErr?.message || 'নেটওয়ার্ক সমস্যা'})। তবুও নিষ্পত্তি সেভ করা যাবে।`,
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
      showToast('নিষ্পত্তির জন্য উপযুক্ত কোনো COD অর্ডার নির্বাচন করা হয়নি।', 'warning');
      return;
    }
    const firstCourierId = eligible[0].courierId;
    if (eligible.some((s) => s.courierId !== firstCourierId)) {
      showToast('প্রতিটি ব্যাচে শুধু একটি কুরিয়ারের অর্ডার নির্বাচন করুন।', 'error');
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
      return { error: err?.message || 'অবৈধ পরিমাণ' };
    }
  }, [activeAccounts, settleAccountId, settleRows, settleCourierName]);

  const handleConfirmSettle = async () => {
    if (settleSubmitting || !settlePreviewCalc || 'error' in settlePreviewCalc) return;
    setSettleSubmitting(true);
    setSettleError(null);
    try {
      let resolvedReceiptUrl = receiptResult || undefined;
      if (!resolvedReceiptUrl && receiptUploadState === 'uploading' && receiptPromiseRef.current) {
        try {
          const uploadedUrl = await Promise.race([
            receiptPromiseRef.current,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
          ]);
          if (uploadedUrl) resolvedReceiptUrl = uploadedUrl;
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
        const thumbUrl = getImageUrl(resolvedReceiptUrl, { width: 200 });
        await Promise.allSettled(
          res.ledgerIds.map((lid) =>
            saveFinReceiptAttachment(
              {
                entryId: lid,
                url: resolvedReceiptUrl!,
                ...(thumbUrl ? { thumbUrl } : {}),
                ...(receiptFileName ? { fileName: receiptFileName } : {}),
              },
              user
            )
          )
        );
      }

      showToast(
        `${formatDigits(res.settledCount + res.disputedCount, numFmt)}টি অর্ডার ${settlePreviewCalc.destAcc.name}-এ নিষ্পত্তি হয়েছে${
          res.disputedCount > 0 ? ` (${formatDigits(res.disputedCount, numFmt)}টি বিতর্কিত)` : ''
        }।`,
        'success'
      );
      setSettleOpen(false);
      resetReceiptState();
      await loadWorkspace(true);
    } catch (err: any) {
      const msg = err?.message || 'কুরিয়ার নিষ্পত্তি ব্যর্থ হয়েছে।';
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
        reason: disputeReason || 'কারণ লেখা হয়নি',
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
        if (!(amt > 0)) throw new Error('শূন্যের চেয়ে বেশি প্রাপ্ত পরিমাণ লিখুন।');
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
        if (!disputeReason.trim()) throw new Error('অবলোপন করতে কারণ লেখা বাধ্যতামূলক।');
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
      showToast('কুরিয়ার বিতর্ক হালনাগাদ হয়েছে।', 'success');
      setDisputeTarget(null);
      await loadWorkspace(true);
    } catch (err: any) {
      setDisputeError(err?.message || 'বিতর্ক সমাধান ব্যর্থ হয়েছে।');
    } finally {
      setDisputeSubmitting(false);
    }
  };

  // Mark Returned Handlers
  const openReturnModal = (snap: OrderSettlementSnapshot) => {
    setReturnTarget(snap);
    setReturnDate(getDhakaIsoDate());
    setReturnOutcome('গ্রাহক গ্রহণ করেননি / হাব থেকে ফেরত এসেছে');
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
      setReturnError('ফেরতের বিবরণ লেখা বাধ্যতামূলক।');
      return;
    }
    if (returnWillOverdraft && !returnAllowOverdraft) {
      setReturnError(
        `এই ফি দিলে ${returnSelectedAccount?.name}-এর ব্যালেন্স ঋণাত্মক হবে (${fmt(returnPredictedAfter || 0)})। প্রয়োজনে Super Admin অনুমোদন ও কারণ দিন।`
      );
      return;
    }
    if (returnAllowOverdraft && !returnOverdraftReason.trim()) {
      setReturnError('ওভারড্রাফট অনুমোদনের কারণ লেখা বাধ্যতামূলক।');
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
        `অর্ডার ফেরত হিসেবে চিহ্নিত হয়েছে।${res.reversedSale ? ' আয় ও COGS রিভার্স হয়েছে।' : ''}${
          res.postedReturnFee ? ' রিটার্ন ফি লেখা হয়েছে।' : ''
        }`,
        'success'
      );
      setReturnTarget(null);
      await loadWorkspace(true);
    } catch (err: any) {
      setReturnError(err?.message || 'ফেরত এন্ট্রি সেভ করা যায়নি।');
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
      setPayError('পরিশোধের পরিমাণ শূন্যের চেয়ে বেশি হতে হবে।');
      return;
    }
    if (payWillOverdraft && !payAllowOverdraft) {
      setPayError(
        `এই পরিশোধে ${paySelectedAccount?.name}-এর ব্যালেন্স ঋণাত্মক হবে (${fmt(payPredictedAfter || 0)})। প্রয়োজনে Super Admin অনুমোদন ও কারণ দিন।`
      );
      return;
    }
    if (payAllowOverdraft && !payOverdraftReason.trim()) {
      setPayError('ওভারড্রাফট অনুমোদনের কারণ লেখা বাধ্যতামূলক।');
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
        showToast(`${payCourierName}-কে ${fmt(amt)} পরিশোধ করা হয়েছে।`, 'success');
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
        showToast(`${payTargetSnapshot.invoiceLabel}-এর কুরিয়ার ফি ${fmt(amt)} পরিশোধ হয়েছে।`, 'success');
      }
      setPayBalanceOpen(false);
      await loadWorkspace(true);
    } catch (err: any) {
      setPayError(err?.message || 'কুরিয়ার পরিশোধ ব্যর্থ হয়েছে।');
    } finally {
      setPaySubmitting(false);
    }
  };

  // Reverse Settlement
  const handleConfirmReverse = async () => {
    if (!reverseTarget || reverseSubmitting) return;
    if (!reverseTarget.order.courierSettlementLedgerId) {
      setReverseError('এই অর্ডারে কোনো নিষ্পত্তি লেজার আইডি নেই।');
      return;
    }
    if (!reverseReason.trim()) {
      setReverseError('রিভার্স করার কারণ লেখা বাধ্যতামূলক।');
      return;
    }
    if (reverseAllowOverdraft && !reverseOverdraftReason.trim()) {
      setReverseError('ওভারড্রাফট অনুমোদনের কারণ লিখুন।');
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
      showToast(`${reverseTarget.invoiceLabel}-এর নিষ্পত্তি রিভার্স করা হয়েছে।`, 'success');
      setReverseTarget(null);
      setReverseReason('');
      setReverseAllowOverdraft(false);
      setReverseOverdraftReason('');
      await loadWorkspace(true);
    } catch (err: any) {
      setReverseError(err?.message || 'নিষ্পত্তি রিভার্স করা যায়নি।');
    } finally {
      setReverseSubmitting(false);
    }
  };

  const statusBadge = (status: OrderCourierSettlementStatus, isOverdue: boolean, ageDays: number) => {
    switch (status) {
      case 'settled':
        return <Badge variant="success" size="xs">নিষ্পত্তি হয়েছে</Badge>;
      case 'disputed':
        return (
          <Badge variant="danger" size="xs">
            বিতর্কিত · {formatDigits(ageDays, numFmt)} দিন
          </Badge>
        );
      case 'returned':
        return <Badge variant="neutral" size="xs">ফেরত</Badge>;
      case 'delivered_unsettled':
        return (
          <Badge variant={isOverdue ? 'danger' : 'warning'} size="xs">
            {isOverdue ? 'সময় পেরিয়েছে' : 'অপেক্ষমান'} · {formatDigits(ageDays, numFmt)} দিন
          </Badge>
        );
      default:
        return (
          <Badge variant="info" size="xs">
            কুরিয়ারের কাছে · {formatDigits(ageDays, numFmt)} দিন
          </Badge>
        );
    }
  };

  return (
    <div className="space-y-3.5">
      <FinanceHeaderBar
        activeTab="fin_courier"
        onNavigate={onNavigate}
        settings={settings}
        loading={loading}
        onRefresh={() => void loadWorkspace(true)}
        numberFormat={numFmt}
      />

      {errorMsg && (
        <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-800 dark:text-rose-300 fin-enter">
          <AlertCircle size={14} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Compact Bangla Info Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2 rounded-2xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 backdrop-blur-md text-[12px] fin-enter">
        <div className="flex items-center gap-2 text-amber-900 dark:text-amber-100">
          <Truck size={14} className="text-[#D4AF37] shrink-0" />
          <span>
            শুধু বাইরের কুরিয়ার (<strong>Carrybee, Steadfast, Paperfly</strong>)। নিজস্ব ডেলিভারি{' '}
            <button
              type="button"
              onClick={() => onNavigate('fin_customer_due')}
              className="underline decoration-dotted font-semibold text-amber-800 dark:text-[#E2C255] hover:opacity-80 cursor-pointer"
            >
              গ্রাহকের বাকি ট্যাবে
            </button>{' '}
            দেখাবে।
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {totalOverdueCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-100/90 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold text-[11px]">
              <ShieldAlert size={12} />
              <span className="tabular-nums">
                {formatCountDisplay(totalOverdueCount, numFmt)}টি সময়সীমা পেরিয়েছে
              </span>
            </span>
          )}
          <button
            type="button"
            onClick={() => onNavigate('fin_settings')}
            className="text-[11px] font-medium text-amber-800/90 dark:text-amber-200/90 hover:underline cursor-pointer tabular-nums"
          >
            সময়সীমা: {formatCountDisplay(thresholdDays, numFmt)} দিন
          </button>
        </div>
      </div>

      {/* 3 Compact Summary Cards */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className="fin-glass-card rounded-2xl p-3.5 space-y-2 animate-pulse">
              <div className="h-3 w-28 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-6 w-24 rounded bg-slate-200 dark:bg-slate-800" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 fin-enter fin-enter-d1">
          <div className="fin-glass-card fin-card-hover rounded-2xl p-3.5" title="হিসাব খাত: কুরিয়ার রিসিভেবল (1300)">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              কুরিয়ারের কাছে পাওনা (COD)
            </div>
            <div className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
              <AnimatedMoney value={courierReceivableNet} format={numFmt} />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              অনিষ্পত্তিকৃত ও বিতর্কিত COD পাওনা
            </p>
          </div>

          <div className="fin-glass-card fin-card-hover rounded-2xl p-3.5" title="হিসাব খাত: কুরিয়ার পেয়েবল (2300)">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
                  কুরিয়ারকে দেয় (ফেরত/বাড়তি পেমেন্ট)
                </div>
                <div className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  <AnimatedMoney value={courierPayableNet} format={numFmt} />
                </div>
              </div>
              <Button
                variant="outline"
                size="xs"
                onClick={openPayPayableModal}
                leftIcon={<Wallet size={11} />}
                className="fin-btn-motion shrink-0"
              >
                কুরিয়ারকে পরিশোধ
              </Button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              রিটার্ন ফি বা বাড়তি পেমেন্ট বকেয়া
            </p>
          </div>

          <div className="fin-glass-card fin-card-hover rounded-2xl p-3.5" title="হিসাব খাত: ধরে রাখা ডেলিভারি চার্জ (2150)">
            <div className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
              ধরে রাখা ডেলিভারি চার্জ
            </div>
            <div className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
              <AnimatedMoney value={deliveryHeldNet} format={numFmt} />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              প্রিপেইড অর্ডারের কুরিয়ার ফি পরিশোধের অপেক্ষায়
            </p>
          </div>
        </div>
      )}

      {/* Per-Courier Compact Cards */}
      {courierSummaryCards.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 fin-enter fin-enter-d2">
          {courierSummaryCards.map((c) => (
            <button
              key={c.courier.id}
              type="button"
              onClick={() =>
                setCourierFilter((prev) => (prev === c.courier.id ? 'all' : c.courier.id))
              }
              className={`fin-card-hover fin-btn-motion text-left rounded-2xl border p-3 cursor-pointer backdrop-blur-md ${
                c.isOverdue
                  ? 'border-rose-300/90 dark:border-rose-800/80 bg-rose-50/55 dark:bg-rose-950/25'
                  : courierFilter === c.courier.id
                  ? 'border-[#D4AF37] bg-amber-50/60 dark:bg-[#D4AF37]/10'
                  : 'border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/75 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-slate-900 dark:text-white truncate">
                  {c.courier.name}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                  {formatCountDisplay(c.unsettledCount, numFmt)}টি বাকি
                </span>
              </div>

              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-[17px] font-bold tabular-nums text-slate-900 dark:text-white">
                  {fmt(c.receivable)}
                </span>
                <span
                  className={`text-[11px] flex items-center gap-1 tabular-nums ${
                    c.isOverdue ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <Clock size={11} />
                  <span>
                    {c.unsettledCount > 0
                      ? `পুরনো ${formatCountDisplay(c.oldestUnsettledAge, numFmt)} দিন`
                      : `চলমান ${formatCountDisplay(c.inTransitCount, numFmt)}টি`}
                  </span>
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Filters & Batch Settle Bar */}
      <div className="fin-glass-card rounded-2xl p-3 space-y-2.5 fin-enter fin-enter-d2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Courier Filter */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCourierFilter('all')}
              className={`fin-btn-motion px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                courierFilter === 'all'
                  ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                  : 'bg-slate-100/80 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300'
              }`}
            >
              সব কুরিয়ার
            </button>
            {externalCouriers.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCourierFilter(c.id)}
                className={`fin-btn-motion px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                  courierFilter === c.id
                    ? 'bg-slate-900 text-[#E2C255] dark:bg-[#D4AF37] dark:text-slate-950'
                    : 'bg-slate-100/80 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300'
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
                className="fin-btn-motion"
              >
                একসাথে নিষ্পত্তি ({formatCountDisplay(selectedSnapshots.length, numFmt)})
              </Button>
            )}

            <select
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
              aria-label="ব্র্যান্ড অনুযায়ী ফিল্টার"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs text-slate-900 dark:text-white"
            >
              <option value="ALL">সব ব্র্যান্ড</option>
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
                placeholder="ইনভয়েস, গ্রাহক, রেফারেন্স..."
                className="pl-7 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white w-44 sm:w-52"
              />
            </div>
          </div>
        </div>

        {/* Bangla Status Filter Chips */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-200/60 dark:border-slate-800/80 pt-2">
          {(
            [
              ['all', 'সব'],
              ['with_courier', 'কুরিয়ারের কাছে'],
              ['delivered_unsettled', 'ডেলিভারি হয়ে নিষ্পত্তির অপেক্ষায়'],
              ['settled', 'নিষ্পত্তি হয়েছে'],
              ['returned', 'ফেরত'],
              ['disputed', 'বিতর্কিত'],
            ] as Array<[StatusFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`fin-btn-motion px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                statusFilter === key
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-950'
                  : 'bg-slate-100/70 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Settlements Table / Mobile Cards */}
      <div className="fin-glass-card rounded-2xl overflow-hidden fin-enter fin-enter-d3">
        {loading ? (
          <div className="p-4 space-y-2.5 animate-pulse">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="h-10 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
            ))}
          </div>
        ) : pagedSnapshots.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={<Truck size={24} className="text-slate-400" />}
              title="মিলে এমন কোনো কুরিয়ার অর্ডার নেই"
              description="কুরিয়ার, অবস্থা, ব্র্যান্ড বা অনুসন্ধান ফিল্টার বদলে আবার চেষ্টা করুন।"
            />
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-950/50 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-2.5 w-8"></th>
                    <th className="py-2 px-2.5">ইনভয়েস</th>
                    <th className="py-2 px-2.5">গ্রাহক / কুরিয়ার</th>
                    <th className="py-2 px-2.5">তারিখ ও অবস্থা</th>
                    <th className="py-2 px-2.5 text-right">ইনভয়েস মোট</th>
                    <th className="py-2 px-2.5 text-right">COD</th>
                    <th className="py-2 px-2.5 text-right">ডেলিভারি</th>
                    <th className="py-2 px-2.5 text-right">সম্ভাব্য ফি</th>
                    <th className="py-2 px-2.5 text-right">প্রাপ্য</th>
                    <th className="py-2 px-2.5 text-right">প্রাপ্ত</th>
                    <th className="py-2 px-2.5 text-right">পার্থক্য</th>
                    <th className="py-2 px-2.5 text-right">কাজ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100/80 dark:divide-slate-800/70">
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
                            ? 'bg-rose-50/55 dark:bg-rose-950/20 hover:bg-rose-50/85 dark:hover:bg-rose-950/35'
                            : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/35'
                        }`}
                      >
                        <td className="py-2 px-2.5 align-top">
                          <input
                            type="checkbox"
                            disabled={disabledBatch}
                            checked={checked}
                            onChange={() => toggleSelectOrder(snap)}
                            aria-label={`${snap.invoiceLabel} নির্বাচন করুন`}
                            className="mt-0.5 w-3.5 h-3.5 rounded border-slate-300 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                          />
                        </td>

                        <td className="py-2 px-2.5 align-top">
                          <div className="flex flex-col gap-0.5">
                            <button
                              type="button"
                              onClick={() => onOpenOrder?.(snap.order.id)}
                              className="inline-flex items-center gap-1 font-mono font-bold text-slate-900 dark:text-white hover:text-[#D4AF37] text-left cursor-pointer whitespace-nowrap"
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

                        <td className="py-2 px-2.5 align-top">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {snap.order.customerName}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {snap.courierName}
                            {snap.order.courierSettlementRef
                              ? ` · রেফ ${snap.order.courierSettlementRef}`
                              : ''}
                          </div>
                        </td>

                        <td className="py-2 px-2.5 align-top">
                          <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300 mb-1 whitespace-nowrap">
                            {formatFinDateLabel(snap.relevantIsoDate, numFmt)}
                          </div>
                          {statusBadge(snap.settlementStatus, snap.isOverdue, snap.ageDays)}
                        </td>

                        <td className="py-2 px-2.5 align-top text-right tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {fmt(snap.invoiceTotal)}
                        </td>
                        <td className="py-2 px-2.5 align-top text-right tabular-nums font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {fmt(snap.codAmount)}
                        </td>
                        <td className="py-2 px-2.5 align-top text-right tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {fmt(snap.deliveryChargeBilled)}
                        </td>
                        <td className="py-2 px-2.5 align-top text-right tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {fmt(snap.expectedCourierFee)}
                        </td>
                        <td className="py-2 px-2.5 align-top text-right tabular-nums font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {fmt(snap.expectedRemit)}
                        </td>
                        <td className="py-2 px-2.5 align-top text-right tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {snap.receivedAmount > 0 ? fmt(snap.receivedAmount) : '—'}
                        </td>
                        <td
                          className={`py-2 px-2.5 align-top text-right tabular-nums font-semibold whitespace-nowrap ${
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

                        <td className="py-2 px-2.5 align-top text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1">
                            {(snap.settlementStatus === 'delivered_unsettled' ||
                              snap.settlementStatus === 'with_courier') && (
                              <>
                                {snap.codAmount > 0 ? (
                                  <Button
                                    variant="primary"
                                    size="xs"
                                    onClick={() => openSettleModalForSnapshots([snap])}
                                    className="fin-btn-motion"
                                  >
                                    নিষ্পত্তি
                                  </Button>
                                ) : !snap.isOwnDelivery &&
                                  !(snap.order.courierFeePaid && snap.order.courierFeePaid > 0) ? (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() => openPayPrepaidFeeModal(snap)}
                                    className="fin-btn-motion"
                                  >
                                    ফি দিন
                                  </Button>
                                ) : null}
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => openReturnModal(snap)}
                                  className="fin-btn-motion"
                                >
                                  ফেরত
                                </Button>
                              </>
                            )}

                            {snap.settlementStatus === 'disputed' && (
                              <Button
                                variant="danger"
                                size="xs"
                                onClick={() => openDisputeModal(snap)}
                                className="fin-btn-motion"
                              >
                                বিতর্ক সমাধান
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
                                    className="fin-btn-motion"
                                  >
                                    রসিদ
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
                                    className="fin-btn-motion"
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

            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800/80">
              {pagedSnapshots.map((snap) => {
                const brandMeta = formatBrandBadgeMeta(snap.order.subBrand, subBrands, companySettings);
                const settlementLedgerId = snap.order.courierSettlementLedgerId || '';
                return (
                  <div
                    key={snap.order.id}
                    className={`p-3 space-y-2 text-[12px] ${
                      snap.isOverdue ? 'bg-rose-50/55 dark:bg-rose-950/20' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onOpenOrder?.(snap.order.id)}
                            className="font-mono font-bold text-slate-900 dark:text-white inline-flex items-center gap-1 cursor-pointer"
                          >
                            <span>{snap.invoiceLabel}</span>
                            {onOpenOrder && <ExternalLink size={10} className="opacity-60" />}
                          </button>
                          <span
                            style={brandMeta.badgeStyle}
                            className="inline-flex px-1.5 py-0.5 rounded border text-[10px] font-bold"
                          >
                            {brandMeta.shortLabel}
                          </span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-300 font-medium mt-0.5">
                          {snap.order.customerName} · {snap.courierName}
                        </div>
                      </div>
                      {statusBadge(snap.settlementStatus, snap.isOverdue, snap.ageDays)}
                    </div>

                    <div className="grid grid-cols-3 gap-2 tabular-nums">
                      <div>
                        <span className="text-[10px] text-slate-500 block">COD</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {fmt(snap.codAmount)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-500 block">প্রাপ্য</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {fmt(snap.expectedRemit)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-slate-500 block">প্রাপ্ত</span>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {snap.receivedAmount > 0 ? fmt(snap.receivedAmount) : '—'}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                      {(snap.settlementStatus === 'delivered_unsettled' ||
                        snap.settlementStatus === 'with_courier') && (
                        <>
                          {snap.codAmount > 0 ? (
                            <Button
                              variant="primary"
                              size="xs"
                              onClick={() => openSettleModalForSnapshots([snap])}
                            >
                              নিষ্পত্তি
                            </Button>
                          ) : !snap.isOwnDelivery &&
                            !(snap.order.courierFeePaid && snap.order.courierFeePaid > 0) ? (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => openPayPrepaidFeeModal(snap)}
                            >
                              ফি দিন
                            </Button>
                          ) : null}
                          <Button variant="ghost" size="xs" onClick={() => openReturnModal(snap)}>
                            ফেরত
                          </Button>
                        </>
                      )}
                      {snap.settlementStatus === 'disputed' && (
                        <Button variant="danger" size="xs" onClick={() => openDisputeModal(snap)}>
                          বিতর্ক সমাধান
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
                              রসিদ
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
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Pagination Footer */}
        {(filteredSnapshots.length > PAGE_SIZE || hasMore) && (
          <div className="px-3.5 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span className="tabular-nums">
              পৃষ্ঠা {formatCountDisplay(pageIndex + 1, numFmt)} /{' '}
              {formatCountDisplay(totalPages, numFmt)} ({formatCountDisplay(filteredSnapshots.length, numFmt)}টি অর্ডার
              {hasMore ? ' · আরো তথ্য আছে' : ''})
            </span>
            <div className="flex items-center gap-1.5">
              {hasMore && (
                <Button
                  variant="secondary"
                  size="xs"
                  isLoading={loadingMore}
                  onClick={() => void handleLoadMoreOrders()}
                  className="fin-btn-motion"
                >
                  আরো লোড (+{formatCountDisplay(PAGE_SIZE, numFmt)})
                </Button>
              )}
              <Button
                variant="outline"
                size="xs"
                disabled={pageIndex <= 0}
                onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                leftIcon={<ChevronLeft size={12} />}
                className="fin-btn-motion"
              >
                আগের
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={pageIndex + 1 >= totalPages}
                onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
                rightIcon={<ChevronRight size={12} />}
                className="fin-btn-motion"
              >
                পরের
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Settle Single / Batch Modal with Double-Entry Preview */}
      <Modal
        isOpen={settleOpen}
        onClose={() => !settleSubmitting && setSettleOpen(false)}
        title={`${settleCourierName} COD নিষ্পত্তি (${formatCountDisplay(settleRows.length, numFmt)}টি অর্ডার)`}
        subtitle="নিশ্চিত করার আগে লেজার এন্ট্রির প্রিভিউ দেখে নিন।"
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
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    টাকা পাওয়ার তারিখ
                  </label>
                  <input
                    type="date"
                    value={settleDate}
                    onChange={(e) => setSettleDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    জমা হবে কোন অ্যাকাউন্টে
                  </label>
                  <select
                    value={settleAccountId}
                    onChange={(e) => setSettleAccountId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — ঋণাত্মক' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    স্টেটমেন্ট রেফারেন্স নং
                  </label>
                  <input
                    type="text"
                    value={settleRefNo}
                    onChange={(e) => setSettleRefNo(e.target.value)}
                    placeholder="যেমন: CB-STMT-1042"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto max-h-64">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-500">
                    <tr>
                      <th className="py-2 px-2.5">অর্ডার / গ্রাহক</th>
                      <th className="py-2 px-2.5 text-right">COD</th>
                      <th className="py-2 px-2.5 text-right">প্রকৃত ফি</th>
                      <th className="py-2 px-2.5 text-right">প্রাপ্য</th>
                      <th className="py-2 px-2.5 text-right">প্রাপ্ত টাকা</th>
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
                          <td className="py-2 px-2.5 text-right tabular-nums">{fmt(r.codAmount)}</td>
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
                          <td className="py-2 px-2.5 text-right tabular-nums font-semibold">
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
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    নোট (ঐচ্ছিক)
                  </label>
                  <input
                    type="text"
                    value={settleNote}
                    onChange={(e) => setSettleNote(e.target.value)}
                    placeholder="মন্তব্য লিখতে পারেন..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    কুরিয়ার স্টেটমেন্ট ছবি (ঐচ্ছিক)
                  </label>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 cursor-pointer text-xs font-semibold">
                      <Upload size={12} />
                      <span>ছবি আপলোড</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleReceiptFileChange}
                        className="hidden"
                      />
                    </label>
                    {receiptUploadState === 'uploading' && (
                      <span className="text-[11px] text-amber-600 tabular-nums">
                        আপলোড হচ্ছে {formatDigits(receiptUploadPct, numFmt)}%...
                      </span>
                    )}
                    {receiptUploadState === 'ready' && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 font-semibold">
                        <CheckCircle2 size={12} /> প্রস্তুত
                      </span>
                    )}
                    {receiptFileName && (
                      <button
                        type="button"
                        onClick={resetReceiptState}
                        className="text-slate-400 hover:text-rose-500 cursor-pointer"
                        title="ছবি সরান"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
                <Button variant="ghost" size="sm" onClick={() => setSettleOpen(false)}>
                  বাতিল
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!settlePreviewCalc || 'error' in settlePreviewCalc}
                  onClick={() => setSettleStep('preview')}
                >
                  প্রিভিউ দেখুন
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
                      অ্যাকাউন্ট: {settlePreviewCalc.destAcc.name}
                    </span>
                    <span className="tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                      মোট প্রাপ্ত: {fmt(settlePreviewCalc.totalReceived)}
                    </span>
                  </div>
                  {settlePreviewCalc.totalShortfall > 0 && (
                    <div className="flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-semibold">
                      <AlertTriangle size={13} />
                      <span>
                        কম পাওয়া {fmt(settlePreviewCalc.totalShortfall)} কুরিয়ারের কাছে পাওনা হিসেবে থাকবে এবং অর্ডারটি বিতর্কিত হবে।
                      </span>
                    </div>
                  )}
                  {settlePreviewCalc.totalExcess > 0 && (
                    <div className="flex items-center gap-1.5 text-amber-700 dark:text-[#E2C255] font-semibold">
                      <ShieldCheck size={13} />
                      <span>
                        বাড়তি পাওয়া {fmt(settlePreviewCalc.totalExcess)} কুরিয়ারকে দেয় হিসেবে জমা হবে।
                      </span>
                    </div>
                  )}
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto max-h-60">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-500">
                      <tr>
                        <th className="py-2 px-2.5">অর্ডার / খাত</th>
                        <th className="py-2 px-2.5 text-right">Dr</th>
                        <th className="py-2 px-2.5 text-right">Cr</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                      {settlePreviewCalc.perOrder.flatMap(({ row, res }) =>
                        res.lines.map((line, lIdx) => (
                          <tr key={`${row.orderId}-${lIdx}`}>
                            <td className="py-1.5 px-2.5">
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
                    পেছনে
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={settleSubmitting}
                    onClick={() => void handleConfirmSettle()}
                  >
                    নিশ্চিত ও পোস্ট করুন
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
        title={`বিতর্ক সমাধান · ${disputeTarget?.invoiceLabel || ''}`}
        subtitle={`বকেয়া কম প্রাপ্তি: ${fmt(disputeTarget?.shortfallAmount || 0)} (${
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
              পরে পাওয়া গেছে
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
              অবলোপন (লস)
            </button>
          </div>

          {disputeMode === 'received_later' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  প্রাপ্ত পরিমাণ
                </label>
                <NumberInput value={disputeRecvAmt} format={numFmt} onChange={setDisputeRecvAmt} />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  পাওয়ার তারিখ
                </label>
                <input
                  type="date"
                  value={disputeDate}
                  onChange={(e) => setDisputeDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  জমা অ্যাকাউন্ট
                </label>
                <select
                  value={disputeAccountId}
                  onChange={(e) => setDisputeAccountId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                >
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — ঋণাত্মক' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  রেফারেন্স নং
                </label>
                <input
                  type="text"
                  value={disputeRefNo}
                  onChange={(e) => setDisputeRefNo(e.target.value)}
                  placeholder="ঐচ্ছিক রেফারেন্স..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  অবলোপনের তারিখ
                </label>
                <input
                  type="date"
                  value={disputeDate}
                  onChange={(e) => setDisputeDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                  কারণ (বাধ্যতামূলক)
                </label>
                <textarea
                  rows={2}
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  placeholder="কেন এই টাকা আর পাওয়া যাবে না লিখুন..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          )}

          {disputePreviewLines && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 bg-slate-50/70 dark:bg-slate-950/60 space-y-1">
              <div className="text-[11px] font-semibold text-slate-500">লেজার প্রিভিউ</div>
              {disputePreviewLines.map((l, i) => (
                <div key={i} className="flex justify-between tabular-nums text-[11px]">
                  <span>
                    <span className="font-mono">{l.coaCode}</span> · {l.coaName}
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
              বাতিল
            </Button>
            <Button
              variant={disputeMode === 'written_off' ? 'danger' : 'primary'}
              size="sm"
              isLoading={disputeSubmitting}
              onClick={() => void handleConfirmDispute()}
            >
              সমাধান নিশ্চিত করুন
            </Button>
          </div>
        </div>
      </Modal>

      {/* Mark Returned Modal */}
      <Modal
        isOpen={Boolean(returnTarget)}
        onClose={() => !returnSubmitting && setReturnTarget(null)}
        title={`কুরিয়ার ফেরত · ${returnTarget?.invoiceLabel || ''}`}
        subtitle="বিক্রয় ও COGS রিভার্স হবে (স্টক সংখ্যা বদলাবে না)।"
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
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                ফেরতের তারিখ
              </label>
              <input
                type="date"
                value={returnDate}
                onChange={(e) => setReturnDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                রিটার্ন কুরিয়ার ফি
              </label>
              <NumberInput value={returnFee} format={numFmt} onChange={setReturnFee} />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              ফি পরিশোধের উৎস (যদি ০-এর বেশি হয়)
            </label>
            <select
              value={returnPayAccId}
              onChange={(e) => setReturnPayAccId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            >
              <option value="">কুরিয়ারকে দেয় (বকেয়া হিসেবে থাকবে)</option>
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  এখনই দিন: {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — ঋণাত্মক' : ''}
                </option>
              ))}
            </select>
          </div>

          {returnWillOverdraft && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
              <div className="font-bold text-rose-800 dark:text-rose-300">
                সতর্কতা: {returnSelectedAccount?.name}-এর ব্যালেন্স হবে {fmt(returnPredictedAfter || 0)}।
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={returnAllowOverdraft}
                  onChange={(e) => setReturnAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin ওভারড্রাফট অনুমোদন (অডিটে সংরক্ষিত হবে)</span>
              </label>
              {returnAllowOverdraft && (
                <input
                  type="text"
                  value={returnOverdraftReason}
                  onChange={(e) => setReturnOverdraftReason(e.target.value)}
                  placeholder="ঋণাত্মক ব্যালেন্স অনুমোদনের কারণ..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                />
              )}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              ফেরতের বিবরণ (বাধ্যতামূলক)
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
              বাতিল
            </Button>
            <Button
              variant="danger"
              size="sm"
              isLoading={returnSubmitting}
              onClick={() => void handleConfirmReturn()}
            >
              ফেরত নিশ্চিত করুন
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
            ? 'কুরিয়ারকে পরিশোধ'
            : `কুরিয়ার ফি পরিশোধ · ${payTargetSnapshot?.invoiceLabel || ''}`
        }
        subtitle={
          payBalanceMode === 'pay_payable'
            ? 'বাইরের কুরিয়ারের বকেয়া পরিশোধ করুন।'
            : `ধরে রাখা ডেলিভারি চার্জ (${fmt(
                payTargetSnapshot?.deliveryChargeBilled || 0
              )}) সমন্বয় করে ফি পরিশোধ হবে।`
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
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                কুরিয়ার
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
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                পরিশোধের তারিখ
              </label>
              <input
                type="date"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                পরিশোধিত পরিমাণ
              </label>
              <NumberInput value={payAmount} format={numFmt} onChange={setPayAmount} />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                কোন অ্যাকাউন্ট থেকে
              </label>
              <select
                value={payAccountId}
                onChange={(e) => setPayAccountId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                {activeAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — ঋণাত্মক' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {payWillOverdraft && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800 space-y-2 text-xs">
              <div className="font-bold text-rose-800 dark:text-rose-300">
                সতর্কতা: {paySelectedAccount?.name}-এর ব্যালেন্স হবে {fmt(payPredictedAfter || 0)}।
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-rose-900 dark:text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={payAllowOverdraft}
                  onChange={(e) => setPayAllowOverdraft(e.target.checked)}
                  className="rounded border-rose-400"
                />
                <span>Super Admin ওভারড্রাফট অনুমোদন (অডিটে সংরক্ষিত হবে)</span>
              </label>
              {payAllowOverdraft && (
                <input
                  type="text"
                  value={payOverdraftReason}
                  onChange={(e) => setPayOverdraftReason(e.target.value)}
                  placeholder="ঋণাত্মক ব্যালেন্স অনুমোদনের কারণ..."
                  className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                />
              )}
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              রেফারেন্স / বিল নং
            </label>
            <input
              type="text"
              value={payRefNo}
              onChange={(e) => setPayRefNo(e.target.value)}
              placeholder="ঐচ্ছিক রেফারেন্স..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
            />
          </div>

          {payBalanceMode === 'pay_payable' && activeAccounts.some((a) => a.id === payAccountId) && (
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] space-y-1">
              {(() => {
                try {
                  const acc = activeAccounts.find((a) => a.id === payAccountId)!;
                  const lines = buildPayCourierPayableLines({
                    amount: payAmount || 0,
                    paymentAccount: acc,
                    courierName: payCourierName,
                  });
                  return lines.map((l, i) => (
                    <div key={i} className="flex justify-between tabular-nums">
                      <span>
                        <span className="font-mono">{l.coaCode}</span> · {l.coaName}
                      </span>
                      <span>{l.debit > 0 ? `Dr ${fmt(l.debit)}` : `Cr ${fmt(l.credit)}`}</span>
                    </div>
                  ));
                } catch {
                  return 'প্রিভিউ দেখতে শূন্যের চেয়ে বেশি পরিমাণ লিখুন।';
                }
              })()}
            </div>
          )}

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setPayBalanceOpen(false)}>
              বাতিল
            </Button>
            <Button
              variant="primary"
              size="sm"
              isLoading={paySubmitting}
              onClick={() => void handleConfirmPayBalance()}
            >
              পরিশোধ নিশ্চিত করুন
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reverse Settlement Modal */}
      <Modal
        isOpen={Boolean(reverseTarget)}
        onClose={() => !reverseSubmitting && setReverseTarget(null)}
        title={`নিষ্পত্তি রিভার্স · ${reverseTarget?.invoiceLabel || ''}`}
        subtitle="একটি ব্যালেন্সড রিভার্সাল এন্ট্রি যুক্ত হবে এবং অর্ডারের স্ট্যাটাস রিসেট হবে।"
        size="sm"
      >
        <div className="space-y-3 text-xs">
          {reverseError && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
              {reverseError}
            </div>
          )}
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              রিভার্সের কারণ (বাধ্যতামূলক)
            </label>
            <textarea
              rows={2}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="কেন নিষ্পত্তিটি রিভার্স করছেন লিখুন..."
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
              <span>ব্যালেন্স ঋণাত্মক হলে Super Admin অনুমোদন</span>
            </label>
            {reverseAllowOverdraft && (
              <input
                type="text"
                value={reverseOverdraftReason}
                onChange={(e) => setReverseOverdraftReason(e.target.value)}
                placeholder="ওভারড্রাফট অনুমোদনের কারণ..."
                className="w-full rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              />
            )}
          </div>
          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button variant="ghost" size="sm" onClick={() => setReverseTarget(null)}>
              বাতিল
            </Button>
            <Button
              variant="danger"
              size="sm"
              isLoading={reverseSubmitting}
              onClick={() => void handleConfirmReverse()}
            >
              রিভার্স নিশ্চিত করুন
            </Button>
          </div>
        </div>
      </Modal>

      <FinReceiptModal entry={receiptModalEntry} onClose={() => setReceiptModalEntry(null)} />
    </div>
  );
};

export default FinanceCourierSettlementView;
