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
import { Button, useToast } from '../../design-system';
import { FinanceShell } from './FinanceShell';
import { FinReceiptModal } from './FinReceiptModal';
import { FinResponsiveSheet } from './FinResponsiveSheet';
import { NumberInput } from './NumberInput';
import { AnimatedMoney, formatCountDisplay } from './finUiKit';

type StatusFilter =
  | 'all'
  | 'with_courier'
  | 'delivered_unsettled'
  | 'settled'
  | 'returned'
  | 'disputed';

type KanbanColumnKey = Exclude<StatusFilter, 'all'>;

interface KanbanColumnMeta {
  key: KanbanColumnKey;
  title: string;
  shortTitle: string;
  accentDotClass: string;
  emptyHint: string;
}

const KANBAN_COLUMNS: KanbanColumnMeta[] = [
  {
    key: 'with_courier',
    title: 'কুরিয়ারের কাছে',
    shortTitle: 'কুরিয়ারের কাছে',
    accentDotClass: 'bg-sky-500',
    emptyHint: 'কুরিয়ারের পথে থাকা কোনো অর্ডার নেই',
  },
  {
    key: 'delivered_unsettled',
    title: 'ডেলিভারি হয়ে অপেক্ষায়',
    shortTitle: 'অপেক্ষায়',
    accentDotClass: 'bg-amber-500',
    emptyHint: 'নিষ্পত্তির অপেক্ষায় কোনো অর্ডার নেই',
  },
  {
    key: 'settled',
    title: 'নিষ্পত্তি হয়েছে',
    shortTitle: 'নিষ্পত্তি',
    accentDotClass: 'bg-emerald-500',
    emptyHint: 'নিষ্পত্তি হওয়া কোনো অর্ডার নেই',
  },
  {
    key: 'returned',
    title: 'ফেরত',
    shortTitle: 'ফেরত',
    accentDotClass: 'bg-slate-400',
    emptyHint: 'কোনো ফেরত অর্ডার নেই',
  },
  {
    key: 'disputed',
    title: 'বিতর্কিত',
    shortTitle: 'বিতর্কিত',
    accentDotClass: 'bg-rose-500',
    emptyHint: 'কোনো বিতর্কিত অর্ডার নেই',
  },
];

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

  // Mobile swipeable column state
  const [mobileActiveCol, setMobileActiveCol] = useState<KanbanColumnKey>('delivered_unsettled');
  const mobileCarouselRef = useRef<HTMLDivElement>(null);

  // Settle Modal / Sheet (Single or Multi-order batch)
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

  // Resolve Dispute Sheet
  const [disputeTarget, setDisputeTarget] = useState<OrderSettlementSnapshot | null>(null);
  const [disputeMode, setDisputeMode] = useState<'received_later' | 'written_off'>('received_later');
  const [disputeRecvAmt, setDisputeRecvAmt] = useState<number | null>(0);
  const [disputeDate, setDisputeDate] = useState(() => getDhakaIsoDate());
  const [disputeAccountId, setDisputeAccountId] = useState('city_bank');
  const [disputeRefNo, setDisputeRefNo] = useState('');
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeSubmitting, setDisputeSubmitting] = useState(false);
  const [disputeError, setDisputeError] = useState<string | null>(null);

  // Mark Returned Sheet
  const [returnTarget, setReturnTarget] = useState<OrderSettlementSnapshot | null>(null);
  const [returnDate, setReturnDate] = useState(() => getDhakaIsoDate());
  const [returnOutcome, setReturnOutcome] = useState('গ্রাহক পাওয়া যায়নি / গুদামে ফেরত এসেছে');
  const [returnFee, setReturnFee] = useState<number | null>(0);
  const [returnPayAccId, setReturnPayAccId] = useState(''); // empty => Courier Payable (2300)
  const [returnAllowOverdraft, setReturnAllowOverdraft] = useState(false);
  const [returnOverdraftReason, setReturnOverdraftReason] = useState('');
  const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);

  // Pay Courier Payable / Pay Prepaid Order Fee Sheet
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

  // Reverse Settlement Sheet & Receipt Viewer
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
            forceRefresh,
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

  const totalOverdueCount = useMemo(
    () => externalSnapshots.filter((s) => s.isOverdue).length,
    [externalSnapshots]
  );

  const baseFilteredSnapshots = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const normBrand = brandFilter !== 'ALL' ? normalizeSubBrandCode(brandFilter) : 'ALL';
    return externalSnapshots.filter((snap) => {
      if (courierFilter !== 'all' && snap.courierId !== courierFilter) return false;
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
  }, [externalSnapshots, courierFilter, brandFilter, searchText]);

  const pagedBaseSnapshots = useMemo(() => {
    const start = pageIndex * PAGE_SIZE;
    return baseFilteredSnapshots.slice(start, start + PAGE_SIZE);
  }, [baseFilteredSnapshots, pageIndex]);

  const totalPages = Math.max(1, Math.ceil(baseFilteredSnapshots.length / PAGE_SIZE));

  const kanbanBuckets = useMemo(() => {
    const map = new Map<KanbanColumnKey, OrderSettlementSnapshot[]>();
    for (const col of KANBAN_COLUMNS) {
      map.set(col.key, []);
    }
    for (const snap of pagedBaseSnapshots) {
      const targetKey = snap.settlementStatus as KanbanColumnKey;
      const list = map.get(targetKey);
      if (list) list.push(snap);
    }

    return KANBAN_COLUMNS.map((col) => {
      const items = map.get(col.key) || [];
      const totalAmount = roundMoney2(
        items.reduce((sum, snap) => {
          if (col.key === 'settled') return sum + (snap.receivedAmount || snap.expectedRemit);
          if (col.key === 'disputed') return sum + (snap.shortfallAmount || snap.expectedRemit);
          if (col.key === 'returned') return sum + (snap.codAmount || snap.invoiceTotal);
          return sum + snap.expectedRemit;
        }, 0)
      );
      return { ...col, items, totalAmount };
    });
  }, [pagedBaseSnapshots]);

  useEffect(() => {
    setPageIndex(0);
  }, [courierFilter, statusFilter, brandFilter, searchText]);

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

  // Sync mobile tab -> carousel scroll + optional column query switch
  const handleSelectMobileCol = (colKey: KanbanColumnKey) => {
    setMobileActiveCol(colKey);
    const idx = KANBAN_COLUMNS.findIndex((c) => c.key === colKey);
    const container = mobileCarouselRef.current;
    if (container && idx >= 0) {
      container.scrollTo({
        left: idx * container.clientWidth,
        behavior: 'smooth',
      });
    }
    if (statusFilter !== 'all' && statusFilter !== colKey) {
      setStatusFilter(colKey);
    }
  };

  const handleMobileCarouselScroll = () => {
    const container = mobileCarouselRef.current;
    if (!container || container.clientWidth <= 0) return;
    const idx = Math.round(container.scrollLeft / container.clientWidth);
    const col = KANBAN_COLUMNS[idx];
    if (col && col.key !== mobileActiveCol) {
      setMobileActiveCol(col.key);
    }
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

  // Open Settle Sheet (single or batch)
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

  const renderOrderCard = (snap: OrderSettlementSnapshot) => {
    const brandMeta = formatBrandBadgeMeta(snap.order.subBrand, subBrands, companySettings);
    const canBatch = snap.settlementStatus === 'delivered_unsettled' && snap.codAmount > 0;
    const checked = selectedOrderIds.has(snap.order.id);
    const disabledBatch =
      !canBatch || (activeBatchCourierId !== null && activeBatchCourierId !== snap.courierId);
    const settlementLedgerId = snap.order.courierSettlementLedgerId || '';

    return (
      <article
        key={snap.order.id}
        className={`fin-glass-card fin-card-hover rounded-xl p-2.5 space-y-2 text-[12px] ${
          snap.isOverdue
            ? '!border-[var(--color-danger-border)] !bg-[var(--color-danger-bg)]'
            : ''
        }`}
      >
        {/* Top Row: Optional batch checkbox + Invoice ID + Red Overdue Day Badge */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            {canBatch && (
              <input
                type="checkbox"
                disabled={disabledBatch}
                checked={checked}
                onChange={() => toggleSelectOrder(snap)}
                aria-label={`${snap.invoiceLabel} নির্বাচন করুন`}
                className="mt-0.5 w-3.5 h-3.5 rounded border-[var(--color-input-border)] accent-gold-500 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
              />
            )}
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => onOpenOrder?.(snap.order.id)}
                className="inline-flex items-center gap-1 font-mono font-bold text-[12px] text-[var(--color-text-primary)] hover:text-gold-300 text-left cursor-pointer transition-colors"
              >
                <span className="truncate">{snap.invoiceLabel}</span>
                {onOpenOrder && <ExternalLink size={10} className="opacity-60 shrink-0" />}
              </button>
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-muted)]">
                <span className="font-semibold text-[var(--color-text-secondary)]">
                  {brandMeta.shortLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span className="truncate">{snap.courierName}</span>
              </div>
            </div>
          </div>

          {snap.isOverdue ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] text-[10px] font-bold tabular-nums shrink-0">
              <Clock size={10} />
              {formatCountDisplay(snap.ageDays, numFmt)} দিন
            </span>
          ) : (
            <span className="text-[10px] font-mono text-[var(--color-text-muted)] tabular-nums shrink-0">
              {formatCountDisplay(snap.ageDays, numFmt)} দিন
            </span>
          )}
        </div>

        {/* Customer & Date */}
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="font-medium text-[var(--color-text-secondary)] truncate">
            {snap.order.customerName}
          </span>
          <span className="font-mono text-[var(--color-text-muted)] shrink-0">
            {formatFinDateLabel(snap.relevantIsoDate, numFmt)}
          </span>
        </div>

        {snap.order.courierSettlementRef && (
          <div className="text-[10px] font-mono text-[var(--color-text-muted)] truncate">
            রেফ: {snap.order.courierSettlementRef}
          </div>
        )}

        {/* Financial Figures */}
        <div className="grid grid-cols-2 gap-1.5 pt-1.5 border-t border-[var(--color-border-subtle)] text-[11px] tabular-nums">
          <div>
            <span className="block text-[10px] text-[var(--color-text-muted)]">COD</span>
            <span className="font-semibold text-[var(--color-text-primary)]">
              {fmt(snap.codAmount)}
            </span>
          </div>
          <div className="text-right">
            <span className="block text-[10px] text-[var(--color-text-muted)]">
              {snap.settlementStatus === 'settled' || snap.settlementStatus === 'disputed'
                ? 'প্রাপ্ত'
                : 'প্রাপ্য'}
            </span>
            <span
              className={`font-bold ${
                snap.settlementStatus === 'settled'
                  ? 'text-[var(--color-success-text)]'
                  : snap.settlementStatus === 'disputed'
                  ? 'text-[var(--color-danger-text)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {snap.settlementStatus === 'settled' || snap.settlementStatus === 'disputed'
                ? fmt(snap.receivedAmount)
                : fmt(snap.expectedRemit)}
            </span>
          </div>
        </div>

        {(snap.settlementStatus === 'settled' || snap.settlementStatus === 'disputed') &&
          snap.difference !== 0 && (
            <div
              className={`flex items-center justify-between text-[11px] font-semibold tabular-nums ${
                snap.difference < 0
                  ? 'text-[var(--color-danger-text)]'
                  : 'text-[var(--color-success-text)]'
              }`}
            >
              <span>পার্থক্য</span>
              <span>{formatBDTAmount(snap.difference, numFmt, { showPlus: true })}</span>
            </div>
          )}

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-end gap-1 pt-1">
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
      </article>
    );
  };

  return (
    <FinanceShell
      activeTab="fin_courier"
      onNavigate={onNavigate}
      loading={loading}
      onRefresh={() => void loadWorkspace(true)}
    >
      <div className="space-y-4">
        {errorMsg && (
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs font-semibold text-[var(--color-danger-text)] fin-enter">
            <AlertCircle size={14} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Unified Hero Strip: 3 Large Numbers + "কুরিয়ারকে পরিশোধ" CTA */}
        {loading ? (
          <div className="fin-glass-hero rounded-2xl p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="h-20 rounded-xl fin-skeleton" />
            ))}
          </div>
        ) : (
          <section
            aria-label="কুরিয়ার সেটেলমেন্ট সারসংক্ষেপ"
            className="fin-glass-hero rounded-2xl overflow-hidden fin-enter"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[var(--color-border-subtle)]">
              {/* KPI 1 */}
              <div className="p-4 flex flex-col justify-between gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[var(--color-text-secondary)]">
                    কুরিয়ারের কাছে পাওনা
                  </span>
                  {totalOverdueCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--color-danger-text)] tabular-nums">
                      <ShieldAlert size={12} />
                      {formatCountDisplay(totalOverdueCount, numFmt)}টি বিলম্বিত
                    </span>
                  )}
                </div>
                <div className="text-2xl sm:text-[26px] font-bold tracking-tight text-[var(--color-text-primary)] leading-tight">
                  <AnimatedMoney value={courierReceivableNet} format={numFmt} />
                </div>
                <p className="text-[11px] text-[var(--color-text-muted)]">
                  Carrybee, Steadfast ও Paperfly অনিষ্পত্তিকৃত COD
                </p>
              </div>

              {/* KPI 2 + CTA Button */}
              <div className="p-4 flex flex-col justify-between gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-[12px] font-semibold text-[var(--color-text-secondary)] block">
                      কুরিয়ারকে দেয়
                    </span>
                    <div className="mt-1 text-2xl sm:text-[26px] font-bold tracking-tight text-[var(--color-text-primary)] leading-tight">
                      <AnimatedMoney value={courierPayableNet} format={numFmt} />
                    </div>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={openPayPayableModal}
                    leftIcon={<Wallet size={13} />}
                    className="fin-btn-motion whitespace-nowrap shrink-0"
                  >
                    কুরিয়ারকে পরিশোধ
                  </Button>
                </div>
                <p className="text-[11px] text-[var(--color-text-muted)]">
                  রিটার্ন ফি বা বাড়তি পেমেন্ট বকেয়া নিষ্পত্তি
                </p>
              </div>

              {/* KPI 3 */}
              <div className="p-4 flex flex-col justify-between gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[var(--color-text-secondary)]">
                    ধরে রাখা ডেলিভারি চার্জ
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('fin_settings')}
                    className="text-[11px] font-medium text-gold-300 hover:underline cursor-pointer tabular-nums"
                  >
                    সময়সীমা: {formatCountDisplay(thresholdDays, numFmt)} দিন
                  </button>
                </div>
                <div className="text-2xl sm:text-[26px] font-bold tracking-tight text-[var(--color-text-primary)] leading-tight">
                  <AnimatedMoney value={deliveryHeldNet} format={numFmt} />
                </div>
                <p className="text-[11px] text-[var(--color-text-muted)]">
                  নিজস্ব ডেলিভারি দেখতে{' '}
                  <button
                    type="button"
                    onClick={() => onNavigate('fin_customer_due')}
                    className="underline decoration-dotted font-semibold text-gold-300 cursor-pointer"
                  >
                    গ্রাহকের বাকি ট্যাবে
                  </button>{' '}
                  যান
                </p>
              </div>
            </div>
          </section>
        )}

        {/* Top Filter & Search Bar */}
        <div className="fin-glass-card rounded-2xl p-3 space-y-2.5 fin-enter fin-enter-d1">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {/* Courier Selector Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCourierFilter('all')}
                className={`fin-btn-motion px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  courierFilter === 'all'
                    ? 'bg-gold-500 text-dark-bg'
                    : 'bg-dark-bg/55 border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                সব কুরিয়ার
              </button>
              {externalCouriers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCourierFilter(c.id)}
                  className={`fin-btn-motion px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    courierFilter === c.id
                      ? 'bg-gold-500 text-dark-bg'
                      : 'bg-dark-bg/55 border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>

            {/* Search, Brand, Batch Action, Load All Columns */}
            <div className="flex flex-wrap items-center gap-2">
              {selectedSnapshots.length > 0 && (
                <Button
                  variant="primary"
                  size="xs"
                  onClick={() => openSettleModalForSnapshots(selectedSnapshots)}
                  leftIcon={<Layers size={12} />}
                  className="fin-btn-motion whitespace-nowrap shrink-0"
                >
                  একসাথে নিষ্পত্তি ({formatCountDisplay(selectedSnapshots.length, numFmt)})
                </Button>
              )}

              <select
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                aria-label="ব্র্যান্ড অনুযায়ী ফিল্টার"
                className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
              >
                <option value="ALL">সব ব্র্যান্ড</option>
                {sellingSubBrands.map((sb) => (
                  <option key={sb.shortCode} value={sb.shortCode}>
                    {sb.name} ({sb.shortCode})
                  </option>
                ))}
              </select>

              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="ইনভয়েস, গ্রাহক, রেফারেন্স..."
                  className="pl-7 pr-3 py-1.5 rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden w-48 sm:w-56"
                />
              </div>

              <button
                type="button"
                onClick={() =>
                  setStatusFilter((prev) => (prev === 'all' ? 'delivered_unsettled' : 'all'))
                }
                className={`fin-btn-motion px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  statusFilter === 'all'
                    ? 'border-gold-500/60 bg-gold-500/15 text-gold-300'
                    : 'border-[var(--color-border-primary)] bg-dark-bg/55 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {statusFilter === 'all' ? 'সব কলাম লোড আছে' : 'সব কলাম একসাথে দেখুন'}
              </button>
            </div>
          </div>
        </div>

        {/* Desktop 5-Column Kanban Board */}
        <section aria-label="কুরিয়ার কানবান বোর্ড" className="hidden md:block fin-enter fin-enter-d2">
          <div className="overflow-x-auto pb-2">
            <div className="grid grid-cols-5 gap-3 min-w-[1080px] items-start">
              {kanbanBuckets.map((col) => {
                const isColumnLoaded =
                  statusFilter === 'all' ||
                  statusFilter === col.key ||
                  (statusFilter === 'delivered_unsettled' &&
                    (col.key === 'settled' || col.key === 'disputed')) ||
                  col.items.length > 0;
                return (
                  <div
                    key={col.key}
                    className="fin-glass-card rounded-2xl p-2.5 flex flex-col gap-2.5 min-h-[260px]"
                  >
                    {/* Column Header: Count + Total Amount */}
                    <div className="px-1.5 py-1 border-b border-[var(--color-border-subtle)] space-y-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${col.accentDotClass}`} />
                          <h2 className="text-[12px] font-bold text-[var(--color-text-primary)] truncate">
                            {col.title}
                          </h2>
                        </div>
                        <span className="text-[11px] font-bold tabular-nums text-[var(--color-text-muted)] shrink-0">
                          {formatCountDisplay(col.items.length, numFmt)}টি
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1 text-[12px] tabular-nums">
                        <span className="font-bold text-[var(--color-text-secondary)]">
                          {fmt(col.totalAmount)}
                        </span>
                        {statusFilter !== col.key && statusFilter !== 'all' && (
                          <button
                            type="button"
                            onClick={() => setStatusFilter(col.key)}
                            className="text-[10px] font-semibold text-gold-300 hover:underline cursor-pointer"
                          >
                            লোড করুন
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Column Body */}
                    {loading ? (
                      <div className="space-y-2">
                        {Array.from({ length: 2 }).map((_, i) => (
                          <div key={i} className="h-24 rounded-xl fin-skeleton" />
                        ))}
                      </div>
                    ) : col.items.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center text-center px-2 py-8">
                        <Truck size={18} className="text-[var(--color-text-muted)] opacity-50 mb-1.5" />
                        <p className="text-[11px] text-[var(--color-text-muted)]">
                          {col.emptyHint}
                        </p>
                        {!isColumnLoaded && (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => setStatusFilter(col.key)}
                            className="mt-2.5 fin-btn-motion"
                          >
                            এই কলাম লোড করুন
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2">{col.items.map(renderOrderCard)}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Mobile Swipeable Column Tabs + Horizontal Snap Kanban Columns */}
        <section aria-label="মোবাইল কুরিয়ার কলাম" className="md:hidden space-y-2.5 fin-enter fin-enter-d2">
          {/* Swipeable Tab Bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
            {kanbanBuckets.map((col) => {
              const active = mobileActiveCol === col.key;
              return (
                <button
                  key={col.key}
                  type="button"
                  onClick={() => handleSelectMobileCol(col.key)}
                  className={`fin-btn-motion inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    active
                      ? 'bg-gold-500 text-dark-bg shadow-xs'
                      : 'fin-glass-card text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${col.accentDotClass}`} />
                  <span>{col.shortTitle}</span>
                  <span className="tabular-nums opacity-80">
                    ({formatCountDisplay(col.items.length, numFmt)})
                  </span>
                </button>
              );
            })}
          </div>

          {/* Swipeable Horizontal Snap Track */}
          <div
            ref={mobileCarouselRef}
            onScroll={handleMobileCarouselScroll}
            className="flex overflow-x-auto snap-x snap-mandatory no-scrollbar gap-3"
          >
            {kanbanBuckets.map((col) => {
              const isColumnLoaded =
                statusFilter === 'all' ||
                statusFilter === col.key ||
                col.items.length > 0;
              return (
                <div
                  key={col.key}
                  className="w-full shrink-0 snap-center fin-glass-card rounded-2xl p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--color-border-subtle)]">
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${col.accentDotClass}`} />
                      <h2 className="text-[14px] font-bold text-[var(--color-text-primary)]">
                        {col.title}
                      </h2>
                    </div>
                    <div className="text-right tabular-nums text-[12px]">
                      <span className="font-bold text-[var(--color-text-primary)]">
                        {fmt(col.totalAmount)}
                      </span>
                      <span className="text-[var(--color-text-muted)] ml-1.5">
                        ({formatCountDisplay(col.items.length, numFmt)})
                      </span>
                    </div>
                  </div>

                  {loading ? (
                    <div className="space-y-2">
                      {Array.from({ length: 3 }).map((_, i) => (
                        <div key={i} className="h-24 rounded-xl fin-skeleton" />
                      ))}
                    </div>
                  ) : col.items.length === 0 ? (
                    <div className="py-8 flex flex-col items-center justify-center text-center">
                      <Truck size={20} className="text-[var(--color-text-muted)] opacity-50 mb-1.5" />
                      <p className="text-[12px] text-[var(--color-text-muted)]">
                        {col.emptyHint}
                      </p>
                      {!isColumnLoaded && (
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => setStatusFilter(col.key)}
                          className="mt-2.5 fin-btn-motion"
                        >
                          এই কলাম লোড করুন
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">{col.items.map(renderOrderCard)}</div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Pagination Footer */}
        {(baseFilteredSnapshots.length > PAGE_SIZE || hasMore) && (
          <div className="fin-glass-card rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-muted)] fin-enter fin-enter-d3">
            <span className="tabular-nums">
              পৃষ্ঠা {formatCountDisplay(pageIndex + 1, numFmt)} /{' '}
              {formatCountDisplay(totalPages, numFmt)} ({formatCountDisplay(baseFilteredSnapshots.length, numFmt)}টি অর্ডার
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

        {/* Settle Single / Batch Responsive Sheet */}
        <FinResponsiveSheet
          isOpen={settleOpen}
          onClose={() => !settleSubmitting && setSettleOpen(false)}
          disableClose={settleSubmitting}
          title={`${settleCourierName} COD নিষ্পত্তি (${formatCountDisplay(settleRows.length, numFmt)}টি অর্ডার)`}
          subtitle="নিশ্চিত করার আগে লেজার এন্ট্রির প্রিভিউ দেখে নিন।"
          size="lg"
        >
          <div className="space-y-4 text-xs">
            {settleError && (
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{settleError}</span>
              </div>
            )}

            {settleStep === 'form' ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                      টাকা পাওয়ার তারিখ
                    </label>
                    <input
                      type="date"
                      value={settleDate}
                      onChange={(e) => setSettleDate(e.target.value)}
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                      জমা হবে কোন অ্যাকাউন্টে
                    </label>
                    <select
                      value={settleAccountId}
                      onChange={(e) => setSettleAccountId(e.target.value)}
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                    >
                      {activeAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — ঋণাত্মক' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                      স্টেটমেন্ট রেফারেন্স নং
                    </label>
                    <input
                      type="text"
                      value={settleRefNo}
                      onChange={(e) => setSettleRefNo(e.target.value)}
                      placeholder="যেমন: CB-STMT-1042"
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                    />
                  </div>
                </div>

                <div className="border border-[var(--color-border-primary)] rounded-xl overflow-x-auto max-h-64 bg-dark-bg/45">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-dark-elevated/90 text-[11px] font-semibold text-[var(--color-text-muted)]">
                      <tr>
                        <th className="py-2 px-2.5">অর্ডার / গ্রাহক</th>
                        <th className="py-2 px-2.5 text-right">COD</th>
                        <th className="py-2 px-2.5 text-right">প্রকৃত ফি</th>
                        <th className="py-2 px-2.5 text-right">প্রাপ্য</th>
                        <th className="py-2 px-2.5 text-right">প্রাপ্ত টাকা</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border-subtle)] text-[var(--color-text-secondary)]">
                      {settleRows.map((r, idx) => {
                        const expRemit = Math.max(0, roundMoney2(r.codAmount - r.actualCourierFee));
                        return (
                          <tr key={r.orderId}>
                            <td className="py-2 px-2.5">
                              <div className="font-mono font-bold text-[var(--color-text-primary)]">
                                {r.invoiceLabel}
                              </div>
                              <div className="text-[11px] text-[var(--color-text-muted)]">{r.customerName}</div>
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
                            <td className="py-2 px-2.5 text-right tabular-nums font-semibold text-[var(--color-text-primary)]">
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
                    <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                      নোট (ঐচ্ছিক)
                    </label>
                    <input
                      type="text"
                      value={settleNote}
                      onChange={(e) => setSettleNote(e.target.value)}
                      placeholder="মন্তব্য লিখতে পারেন..."
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                      কুরিয়ার স্টেটমেন্ট ছবি (ঐচ্ছিক)
                    </label>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--color-border-primary)] bg-dark-bg/55 hover:bg-dark-elevated text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] cursor-pointer text-xs font-semibold transition-colors">
                        <Upload size={12} className="text-gold-400" />
                        <span>ছবি আপলোড</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleReceiptFileChange}
                          className="hidden"
                        />
                      </label>
                      {receiptUploadState === 'uploading' && (
                        <span className="text-[11px] text-[var(--color-warning-text)] tabular-nums">
                          আপলোড হচ্ছে {formatDigits(receiptUploadPct, numFmt)}%...
                        </span>
                      )}
                      {receiptUploadState === 'ready' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--color-success-text)] font-semibold">
                          <CheckCircle2 size={12} /> প্রস্তুত
                        </span>
                      )}
                      {receiptFileName && (
                        <button
                          type="button"
                          onClick={resetReceiptState}
                          className="text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] cursor-pointer"
                          title="ছবি সরান"
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="pt-3 flex justify-end gap-2 border-t border-[var(--color-border-subtle)]">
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
                  <div className="p-3 rounded-xl bg-dark-bg/55 border border-[var(--color-border-primary)] space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--color-text-primary)]">
                        অ্যাকাউন্ট: {settlePreviewCalc.destAcc.name}
                      </span>
                      <span className="tabular-nums font-bold text-[var(--color-success-text)]">
                        মোট প্রাপ্ত: {fmt(settlePreviewCalc.totalReceived)}
                      </span>
                    </div>
                    {settlePreviewCalc.totalShortfall > 0 && (
                      <div className="flex items-center gap-1.5 text-[var(--color-danger-text)] font-semibold">
                        <AlertTriangle size={13} />
                        <span>
                          কম পাওয়া {fmt(settlePreviewCalc.totalShortfall)} কুরিয়ারের কাছে পাওনা হিসেবে থাকবে এবং অর্ডারটি বিতর্কিত হবে।
                        </span>
                      </div>
                    )}
                    {settlePreviewCalc.totalExcess > 0 && (
                      <div className="flex items-center gap-1.5 text-gold-300 font-semibold">
                        <ShieldCheck size={13} />
                        <span>
                          বাড়তি পাওয়া {fmt(settlePreviewCalc.totalExcess)} কুরিয়ারকে দেয় হিসেবে জমা হবে।
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="border border-[var(--color-border-primary)] rounded-xl overflow-x-auto max-h-60 bg-dark-bg/45">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-dark-elevated/90 text-[11px] font-semibold text-[var(--color-text-muted)]">
                        <tr>
                          <th className="py-2 px-2.5">অর্ডার / খাত</th>
                          <th className="py-2 px-2.5 text-right">Dr</th>
                          <th className="py-2 px-2.5 text-right">Cr</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--color-border-subtle)] tabular-nums text-[var(--color-text-secondary)]">
                        {settlePreviewCalc.perOrder.flatMap(({ row, res }) =>
                          res.lines.map((line, lIdx) => (
                            <tr key={`${row.orderId}-${lIdx}`}>
                              <td className="py-1.5 px-2.5">
                                <span className="font-mono font-bold mr-1.5 text-[var(--color-text-primary)]">{line.coaCode}</span>
                                <span className="text-[var(--color-text-secondary)]">{line.coaName}</span>
                                <span className="text-[11px] text-[var(--color-text-muted)] ml-1.5">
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

                  <div className="pt-3 flex justify-between gap-2 border-t border-[var(--color-border-subtle)]">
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
        </FinResponsiveSheet>

        {/* Resolve Dispute Sheet */}
        <FinResponsiveSheet
          isOpen={Boolean(disputeTarget)}
          onClose={() => !disputeSubmitting && setDisputeTarget(null)}
          disableClose={disputeSubmitting}
          title={`বিতর্ক সমাধান · ${disputeTarget?.invoiceLabel || ''}`}
          subtitle={`বকেয়া কম প্রাপ্তি: ${fmt(disputeTarget?.shortfallAmount || 0)} (${
            disputeTarget?.courierName || ''
          })`}
          size="md"
        >
          <div className="space-y-4 text-xs">
            {disputeError && (
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)]">
                {disputeError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDisputeMode('received_later')}
                className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                  disputeMode === 'received_later'
                    ? 'border-gold-500/70 bg-gold-500/15 text-gold-300'
                    : 'border-[var(--color-border-primary)] bg-dark-bg/55 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                পরে পাওয়া গেছে
              </button>
              <button
                type="button"
                onClick={() => setDisputeMode('written_off')}
                className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                  disputeMode === 'written_off'
                    ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                    : 'border-[var(--color-border-primary)] bg-dark-bg/55 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                অবলোপন (লস)
              </button>
            </div>

            {disputeMode === 'received_later' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                    প্রাপ্ত পরিমাণ
                  </label>
                  <NumberInput value={disputeRecvAmt} format={numFmt} onChange={setDisputeRecvAmt} />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                    পাওয়ার তারিখ
                  </label>
                  <input
                    type="date"
                    value={disputeDate}
                    onChange={(e) => setDisputeDate(e.target.value)}
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                    জমা অ্যাকাউন্ট
                  </label>
                  <select
                    value={disputeAccountId}
                    onChange={(e) => setDisputeAccountId(e.target.value)}
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                  >
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({fmt(a.currentBalance)}){a.currentBalance < 0 ? ' — ঋণাত্মক' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                    রেফারেন্স নং
                  </label>
                  <input
                    type="text"
                    value={disputeRefNo}
                    onChange={(e) => setDisputeRefNo(e.target.value)}
                    placeholder="ঐচ্ছিক রেফারেন্স..."
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                    অবলোপনের তারিখ
                  </label>
                  <input
                    type="date"
                    value={disputeDate}
                    onChange={(e) => setDisputeDate(e.target.value)}
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                    কারণ (বাধ্যতামূলক)
                  </label>
                  <textarea
                    rows={2}
                    value={disputeReason}
                    onChange={(e) => setDisputeReason(e.target.value)}
                    placeholder="কেন এই টাকা আর পাওয়া যাবে না লিখুন..."
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                  />
                </div>
              </div>
            )}

            {disputePreviewLines && (
              <div className="border border-[var(--color-border-primary)] rounded-xl p-2.5 bg-dark-bg/55 space-y-1">
                <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">লেজার প্রিভিউ</div>
                {disputePreviewLines.map((l, i) => (
                  <div key={i} className="flex justify-between tabular-nums text-[11px] text-[var(--color-text-secondary)]">
                    <span>
                      <span className="font-mono text-[var(--color-text-primary)]">{l.coaCode}</span> · {l.coaName}
                    </span>
                    <span className="font-mono text-[var(--color-text-primary)]">
                      {l.debit > 0 ? `Dr ${fmt(l.debit)}` : `Cr ${fmt(l.credit)}`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-3 flex justify-end gap-2 border-t border-[var(--color-border-subtle)]">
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
        </FinResponsiveSheet>

        {/* Mark Returned Sheet */}
        <FinResponsiveSheet
          isOpen={Boolean(returnTarget)}
          onClose={() => !returnSubmitting && setReturnTarget(null)}
          disableClose={returnSubmitting}
          title={`কুরিয়ার ফেরত · ${returnTarget?.invoiceLabel || ''}`}
          subtitle="বিক্রয় ও COGS রিভার্স হবে (স্টক সংখ্যা বদলাবে না)।"
          size="md"
        >
          <div className="space-y-3 text-xs">
            {returnError && (
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)]">
                {returnError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                  ফেরতের তারিখ
                </label>
                <input
                  type="date"
                  value={returnDate}
                  onChange={(e) => setReturnDate(e.target.value)}
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                  রিটার্ন কুরিয়ার ফি
                </label>
                <NumberInput value={returnFee} format={numFmt} onChange={setReturnFee} />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                ফি পরিশোধের উৎস (যদি ০-এর বেশি হয়)
              </label>
              <select
                value={returnPayAccId}
                onChange={(e) => setReturnPayAccId(e.target.value)}
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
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
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] space-y-2 text-xs">
                <div className="font-bold text-[var(--color-danger-text)]">
                  সতর্কতা: {returnSelectedAccount?.name}-এর ব্যালেন্স হবে {fmt(returnPredictedAfter || 0)}।
                </div>
                <label className="inline-flex items-center gap-2 font-semibold text-[var(--color-danger-text)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={returnAllowOverdraft}
                    onChange={(e) => setReturnAllowOverdraft(e.target.checked)}
                    className="rounded border-[var(--color-danger-border)] accent-rose-500"
                  />
                  <span>Super Admin ওভারড্রাফ্ট অনুমোদন (অডিটে সংরক্ষিত হবে)</span>
                </label>
                {returnAllowOverdraft && (
                  <input
                    type="text"
                    value={returnOverdraftReason}
                    onChange={(e) => setReturnOverdraftReason(e.target.value)}
                    placeholder="ঋণাত্মক ব্যালেন্স অনুমোদনের কারণ..."
                    className="w-full rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                  />
                )}
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                ফেরতের বিবরণ (বাধ্যতামূলক)
              </label>
              <input
                type="text"
                value={returnOutcome}
                onChange={(e) => setReturnOutcome(e.target.value)}
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
              />
            </div>

            <div className="pt-3 flex justify-end gap-2 border-t border-[var(--color-border-subtle)]">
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
        </FinResponsiveSheet>

        {/* Pay Courier Payable / Prepaid Order Fee Sheet */}
        <FinResponsiveSheet
          isOpen={payBalanceOpen}
          onClose={() => !paySubmitting && setPayBalanceOpen(false)}
          disableClose={paySubmitting}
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
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)]">
                {payError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                  কুরিয়ার
                </label>
                {payBalanceMode === 'pay_payable' ? (
                  <select
                    value={payCourierName}
                    onChange={(e) => setPayCourierName(e.target.value)}
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                  >
                    {externalCouriers.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="px-2.5 py-1.5 rounded-xl bg-dark-bg/55 border border-[var(--color-border-primary)] text-[var(--color-text-primary)] font-semibold">
                    {payCourierName}
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                  পরিশোধের তারিখ
                </label>
                <input
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs font-mono text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                  পরিশোধিত পরিমাণ
                </label>
                <NumberInput value={payAmount} format={numFmt} onChange={setPayAmount} />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                  কোন অ্যাকাউন্ট থেকে
                </label>
                <select
                  value={payAccountId}
                  onChange={(e) => setPayAccountId(e.target.value)}
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] focus:border-gold-500 focus:outline-hidden"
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
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] space-y-2 text-xs">
                <div className="font-bold text-[var(--color-danger-text)]">
                  সতর্কতা: {paySelectedAccount?.name}-এর ব্যালেন্স হবে {fmt(payPredictedAfter || 0)}।
                </div>
                <label className="inline-flex items-center gap-2 font-semibold text-[var(--color-danger-text)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={payAllowOverdraft}
                    onChange={(e) => setPayAllowOverdraft(e.target.checked)}
                    className="rounded border-[var(--color-danger-border)] accent-rose-500"
                  />
                  <span>Super Admin ওভারড্রাফ্ট অনুমোদন (অডিটে সংরক্ষিত হবে)</span>
                </label>
                {payAllowOverdraft && (
                  <input
                    type="text"
                    value={payOverdraftReason}
                    onChange={(e) => setPayOverdraftReason(e.target.value)}
                    placeholder="ঋণাত্মক ব্যালেন্স অনুমোদনের কারণ..."
                    className="w-full rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                  />
                )}
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                রেফারেন্স / বিল নং
              </label>
              <input
                type="text"
                value={payRefNo}
                onChange={(e) => setPayRefNo(e.target.value)}
                placeholder="ঐচ্ছিক রেফারেন্স..."
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
              />
            </div>

            {payBalanceMode === 'pay_payable' && activeAccounts.some((a) => a.id === payAccountId) && (
              <div className="p-2.5 rounded-xl bg-dark-bg/55 border border-[var(--color-border-primary)] text-[11px] space-y-1 text-[var(--color-text-secondary)]">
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
                          <span className="font-mono text-[var(--color-text-primary)]">{l.coaCode}</span> · {l.coaName}
                        </span>
                        <span className="font-mono text-[var(--color-text-primary)]">{l.debit > 0 ? `Dr ${fmt(l.debit)}` : `Cr ${fmt(l.credit)}`}</span>
                      </div>
                    ));
                  } catch {
                    return 'প্রিভিউ দেখতে শূন্যের চেয়ে বেশি পরিমাণ লিখুন।';
                  }
                })()}
              </div>
            )}

            <div className="pt-3 flex justify-end gap-2 border-t border-[var(--color-border-subtle)]">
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
        </FinResponsiveSheet>

        {/* Reverse Settlement Sheet */}
        <FinResponsiveSheet
          isOpen={Boolean(reverseTarget)}
          onClose={() => !reverseSubmitting && setReverseTarget(null)}
          disableClose={reverseSubmitting}
          title={`নিষ্পত্তি রিভার্স · ${reverseTarget?.invoiceLabel || ''}`}
          subtitle="একটি ব্যালেন্সড রিভার্সাল এন্ট্রি যুক্ত হবে এবং অর্ডারের স্ট্যাটাস রিসেট হবে।"
          size="md"
        >
          <div className="space-y-3 text-xs">
            {reverseError && (
              <div className="p-2.5 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)]">
                {reverseError}
              </div>
            )}
            <div>
              <label className="block text-[11px] font-semibold text-[var(--color-text-secondary)] mb-1">
                রিভার্সের কারণ (বাধ্যতামূলক)
              </label>
              <textarea
                rows={2}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="কেন নিষ্পত্তিটি রিভার্স করছেন লিখুন..."
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
              />
            </div>
            <div className="p-2.5 rounded-xl bg-dark-bg/55 border border-[var(--color-border-primary)] space-y-2 text-xs">
              <label className="inline-flex items-center gap-2 font-semibold text-[var(--color-text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={reverseAllowOverdraft}
                  onChange={(e) => setReverseAllowOverdraft(e.target.checked)}
                  className="rounded border-[var(--color-input-border)] accent-rose-500"
                />
                <span>ব্যালেন্স ঋণাত্মক হলে Super Admin অনুমোদন</span>
              </label>
              {reverseAllowOverdraft && (
                <input
                  type="text"
                  value={reverseOverdraftReason}
                  onChange={(e) => setReverseOverdraftReason(e.target.value)}
                  placeholder="ওভারড্রাফট অনুমোদনের কারণ..."
                  className="w-full rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-input-bg)] px-2.5 py-1.5 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-input-placeholder)] focus:border-gold-500 focus:outline-hidden"
                />
              )}
            </div>
            <div className="pt-3 flex justify-end gap-2 border-t border-[var(--color-border-subtle)]">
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
        </FinResponsiveSheet>

        <FinReceiptModal entry={receiptModalEntry} onClose={() => setReceiptModalEntry(null)} />
      </div>
    </FinanceShell>
  );
};

export default FinanceCourierSettlementView;
