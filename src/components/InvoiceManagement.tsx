import React, { useState, useEffect, useRef, useMemo } from 'react';
import SafeModalPortal from './SafeModalPortal';
import { LazyQRCodeSVG } from './LazyQRCodeSVG';
import { 
  Search, 
  Receipt, 
  Trash2, 
  FileText, 
  AlertCircle, 
  X, 
  CheckCircle, 
  ArrowUpDown, 
  ChevronRight, 
  Download, 
  Printer,
  ShieldAlert, 
  Eraser, 
  Check,
  QrCode,
  ExternalLink
} from 'lucide-react';
import type { QueryDocumentSnapshot, DocumentData } from '../firebase/meteredFirestore';
import { Invoice, UserProfile, Order, CompanySettings, Product, SubBrand } from '../types';
import { getInvoicesPage, getCollectionCount, voidInvoiceRecord, getOrdersPage, getCompanySettings, getProductsPage, localStore } from '../firebase/db';
import { useVirtualRows } from '../hooks/useVirtualRows';
import { getRolePermissions, getCachedRolePermissionsSync } from '../firebase/preOrderBootstrap';
import { getBrandLogo, getSubBrandCompanyInfo } from '../utils/brandLogos';
import { getImageUrl } from '../utils/imgUrl';
import { sanitizeClonedDomForHtml2Canvas } from '../utils/html2canvasColorSanitize';
import { BENGALI_FONT_FAMILY, ensureBengaliFontLoaded } from '../utils/bengaliFont';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  isLegacySatCode,
  matchesGlobalBrandFilter,
  sanitizeHexColor,
} from '../utils/subBrands';
import { AnimatedNumber } from '../design-system';
import { roundMoney2 } from '../finance/format';
import { registerNativePrintBackHandler } from '../utils/androidBackButton';

interface InvoiceManagementProps {
  user: UserProfile | null;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  companySettings?: CompanySettings | null;
}

export default function InvoiceManagement({
  user,
  subBrands,
  globalBrandFilter = 'ALL',
  companySettings: companySettingsProp
}: InvoiceManagementProps) {
  const [invoices, setInvoices] = useState<Invoice[]>(() => localStore.get<Invoice[]>('invoices') || []);
  const [orders, setOrders] = useState<Order[]>(() => localStore.get<Order[]>('orders') || []);
  const [products, setProducts] = useState<Product[]>(
    () =>
      localStore.get<Product[]>('products_active') ||
      localStore.get<Product[]>('products_archived') ||
      localStore.get<Product[]>('products') ||
      []
  );
  const [companySettings, setCompanySettings] = useState<CompanySettings | null>(
    () => companySettingsProp ?? localStore.get<CompanySettings>('company_settings')
  );
  const effectiveCompanySettings = companySettingsProp ?? companySettings;
  const publicVerificationBaseUrl = (() => {
    const raw = (effectiveCompanySettings?.publicAppUrl || '').trim().replace(/\/+$/, '');
    if (raw && /^https?:\/\//i.test(raw)) return raw;
    return typeof window !== 'undefined' ? window.location.origin.replace(/\/+$/, '') : '';
  })();
  const [loading, setLoading] = useState<boolean>(() => !(localStore.get<Invoice[]>('invoices')?.length));
  const [lastInvoiceDoc, setLastInvoiceDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [totalInvoicesCount, setTotalInvoicesCount] = useState<number>(0);
  const [hasMoreInvoices, setHasMoreInvoices] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSizeChoice, setPageSizeChoice] = useState<'25' | '100' | 'all'>('25');
  const pageSize = pageSizeChoice === 'all' ? Math.max(25, invoices.length) : Number(pageSizeChoice);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  
  // Search and Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [subBrandFilter, setSubBrandFilter] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('');
  const [voidFilter, setVoidFilter] = useState('all'); // all, active, voided
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');

  // Modals
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [rolePermissions, setRolePermissions] = useState<any>(() => getCachedRolePermissionsSync());

  // Signature States
  const [isDrawing, setIsDrawing] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const pdfTaskIdRef = useRef(0);
  const printTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!selectedInvoice) return;
    return registerNativePrintBackHandler(() => {
      const hadPendingPrint = printTimerRef.current !== null;
      if (hadPendingPrint) {
        window.clearTimeout(printTimerRef.current!);
        printTimerRef.current = null;
      }
      if (isGeneratingPdf || hadPendingPrint) {
        pdfTaskIdRef.current += 1;
        setIsGeneratingPdf(false);
        setLoading(false);
        setSelectedInvoice(null);
        return true;
      }
      return false;
    });
  }, [selectedInvoice, isGeneratingPdf]);

  useEffect(() => {
    return () => {
      pdfTaskIdRef.current += 1;
      if (printTimerRef.current !== null) {
        window.clearTimeout(printTimerRef.current);
        printTimerRef.current = null;
      }
    };
  }, []);

  // Responsive A4 preview scaling (print & PDF stay untouched at real 210mm A4)
  const A4_PREVIEW_WIDTH_PX = 794;
  const A4_PREVIEW_MIN_HEIGHT_PX = 1123;
  const invoicePreviewContainerRef = useRef<HTMLDivElement | null>(null);
  const invoicePrintAreaRef = useRef<HTMLDivElement | null>(null);
  const [previewScale, setPreviewScale] = useState(1);
  const [previewNaturalHeight, setPreviewNaturalHeight] = useState(A4_PREVIEW_MIN_HEIGHT_PX);

  useEffect(() => {
    if (!selectedInvoice) {
      setPreviewScale(1);
      setPreviewNaturalHeight(A4_PREVIEW_MIN_HEIGHT_PX);
      return;
    }

    const updateScale = () => {
      const container = invoicePreviewContainerRef.current;
      const sheet = invoicePrintAreaRef.current;
      if (container) {
        const availableWidth = container.clientWidth;
        if (availableWidth > 0) {
          setPreviewScale(Math.min(1, availableWidth / A4_PREVIEW_WIDTH_PX));
        }
      }
      if (sheet) {
        const measuredHeight = sheet.offsetHeight;
        if (measuredHeight > 0) {
          setPreviewNaturalHeight(measuredHeight);
        }
      }
    };

    updateScale();
    const rafId = window.requestAnimationFrame(updateScale);

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateScale);
      if (invoicePreviewContainerRef.current) ro.observe(invoicePreviewContainerRef.current);
      if (invoicePrintAreaRef.current) ro.observe(invoicePrintAreaRef.current);
      return () => {
        window.cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }

    window.addEventListener('resize', updateScale);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateScale);
    };
  }, [selectedInvoice]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, subBrandFilter, paymentStatusFilter, voidFilter, sortOrder, dateFrom, dateTo]);

  const referenceLoadedRef = useRef(false);

  const fetchData = async (
    fromVal: string = dateFrom,
    toVal: string = dateTo,
    includeReference: boolean = !referenceLoadedRef.current
  ) => {
    if (invoices.length === 0) setLoading(true);
    setError('');
    try {
      const invoicesPagePromise = getInvoicesPage({
        pageSize: 30,
        dateFrom: fromVal || undefined,
        dateTo: toVal || undefined,
      });

      if (includeReference) {
        const [invoicesPage, totalCount, ordersData, settingsData, productsData, permsData] = await Promise.all([
          invoicesPagePromise,
          getCollectionCount('invoices').catch(() => 0),
          getOrdersPage({ pageSize: 30 }).then((p) => p.items),
          getCompanySettings(),
          getProductsPage({ pageSize: 30, archived: false, status: 'approved' }).then((p) => p.items),
          getRolePermissions()
        ]);
        referenceLoadedRef.current = true;
        setCompanySettings(settingsData);
        setInvoices(invoicesPage.items || []);
        setLastInvoiceDoc(invoicesPage.lastDoc);
        setHasMoreInvoices(invoicesPage.hasMore);
        if (totalCount > 0) setTotalInvoicesCount(totalCount);
        setOrders(ordersData || []);
        setProducts(productsData || []);
        if (permsData) setRolePermissions(permsData);
      } else {
        const invoicesPage = await invoicesPagePromise;
        setInvoices(invoicesPage.items || []);
        setLastInvoiceDoc(invoicesPage.lastDoc);
        setHasMoreInvoices(invoicesPage.hasMore);
      }
    } catch (err: any) {
      console.error('InvoiceManagement: Error fetching data:', err);
      setError('Could not retrieve invoices. Verify your connection.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData(dateFrom, dateTo);
  }, [dateFrom, dateTo]);

  useEffect(() => {
    void ensureBengaliFontLoaded();
  }, []);

  const handleLoadMoreInvoices = async () => {
    if (!lastInvoiceDoc || loadingMore) return;
    setLoadingMore(true);
    try {
      const invoicesPage = await getInvoicesPage({
        pageSize: 30,
        cursor: lastInvoiceDoc,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      });
      setInvoices((prev) => [...prev, ...(invoicesPage.items || [])]);
      setLastInvoiceDoc(invoicesPage.lastDoc);
      setHasMoreInvoices(invoicesPage.hasMore);
    } catch (err) {
      console.error('InvoiceManagement: Failed loading older invoices:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  const hasVoidPermission = () => {
    if (user?.role === 'superadmin') return true;
    const override = user?.permissionOverrides?.voidInvoice;
    if (override === true) return true;
    if (override === false) return false;
    
    if (user?.role === 'admin') {
      return rolePermissions?.admin?.voidInvoice === true;
    }
    if (user?.role === 'staff') {
      return rolePermissions?.staff?.voidInvoice === true;
    }
    return false;
  };

  const isAdminOrSuper = user?.role === 'superadmin' || (user?.role as string) === 'super_admin' || user?.role === 'admin';
  const allSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings: effectiveCompanySettings }),
    [subBrands, effectiveCompanySettings]
  );
  const allowedBrandIds = useMemo(
    () => getUserAllowedSubBrandIds(user, subBrands, { includeInactive: true, companySettings: effectiveCompanySettings }),
    [user, subBrands, effectiveCompanySettings]
  );
  const filterBrandOptions = useMemo(
    () => (isAdminOrSuper ? allSellingSubBrands : allSellingSubBrands.filter((sb) => allowedBrandIds.includes(sb.shortCode))),
    [isAdminOrSuper, allSellingSubBrands, allowedBrandIds]
  );

  // Filter & Search Invoices
  const filteredInvoices = useMemo(() => invoices.filter(inv => {
    if (!inv) return false;
    if (!isAdminOrSuper && inv.subBrand && !allowedBrandIds.includes(inv.subBrand)) {
      return false;
    }
    if (!matchesGlobalBrandFilter(inv.subBrand, globalBrandFilter)) {
      return false;
    }

    const queryLower = (debouncedSearch || '').toLowerCase().trim();
    const invNumber = (inv.invoiceNumber || '').toLowerCase();
    const custName = (inv.customerName || '').toLowerCase();
    const custPhone = inv.customerPhone || '';
    const ordId = (inv.orderId || '').toLowerCase();
    const custId = (inv.customerId || '').toLowerCase();

    const matchesSearch = !queryLower || 
      invNumber.includes(queryLower) ||
      custName.includes(queryLower) ||
      custPhone.includes(queryLower) ||
      ordId.includes(queryLower) ||
      custId.includes(queryLower);

    const matchesSubBrand =
      subBrandFilter === ''
        ? true
        : subBrandFilter === 'LEGACY_SAT'
        ? isLegacySatCode(inv.subBrand)
        : inv.subBrand === subBrandFilter;
    const matchesPayment = paymentStatusFilter === '' || inv.paymentStatus === paymentStatusFilter;
    
    let matchesVoid = true;
    if (voidFilter === 'active') matchesVoid = !inv.voided;
    if (voidFilter === 'voided') matchesVoid = !!inv.voided;

    return matchesSearch && matchesSubBrand && matchesPayment && matchesVoid;
  }).sort((a, b) => {
    const timeA = a.generatedAt || 0;
    const timeB = b.generatedAt || 0;
    return sortOrder === 'desc' ? timeB - timeA : timeA - timeB;
  }), [invoices, debouncedSearch, subBrandFilter, paymentStatusFilter, voidFilter, sortOrder, globalBrandFilter, isAdminOrSuper, allowedBrandIds]);

  const totalPages = pageSizeChoice === 'all' ? 1 : Math.max(1, Math.ceil(filteredInvoices.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedInvoices = useMemo(() => {
    if (pageSizeChoice === 'all') return filteredInvoices;
    const start = (safePage - 1) * pageSize;
    return filteredInvoices.slice(start, start + pageSize);
  }, [filteredInvoices, safePage, pageSize, pageSizeChoice]);

  const vInvoices = useVirtualRows({
    itemCount: paginatedInvoices.length,
    rowHeight: 58,
    overscan: 8,
    threshold: 80,
  });
  const renderedInvoices = vInvoices.isVirtualized
    ? paginatedInvoices.slice(vInvoices.startIndex, vInvoices.endIndex)
    : paginatedInvoices;

  const handleVoidInvoice = async () => {
    if (!selectedInvoice) return;
    if (!hasVoidPermission()) {
      setError('You do not have administrative clearance to void invoices.');
      return;
    }

    if (!voidReason.trim()) {
      setError('Please provide a void reason.');
      return;
    }

    setError('');
    setSuccess('');
    try {
      await voidInvoiceRecord(
        selectedInvoice.id,
        voidReason.trim(),
        user?.id || 'sys',
        user?.name || 'Operator'
      );
      setSuccess(`Invoice ${selectedInvoice.invoiceNumber} has been successfully voided.`);
      setShowVoidModal(false);
      setVoidReason('');
      
      const voidPatch = {
        voided: true,
        voidedReason: voidReason.trim(),
        voidedBy: user?.name || 'Operator',
        voidedAt: Date.now()
      };
      // Update local state immediately
      setSelectedInvoice(prev => prev ? { ...prev, ...voidPatch } : null);
      setInvoices(prev => prev.map(i => i.id === selectedInvoice.id ? { ...i, ...voidPatch } : i));
    } catch (err: any) {
      console.error('Void invoice failed:', err);
      setError('Failed to void invoice. Please try again.');
    }
  };

  // Signature Pad Drawing functions
  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    setIsDrawing(true);
    ctx.beginPath();
    
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    
    // Scale factor to map client coords to actual canvas size
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    
    ctx.moveTo((clientX - rect.left) * scaleX, (clientY - rect.top) * scaleY);
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    
    ctx.lineTo((clientX - rect.left) * scaleX, (clientY - rect.top) * scaleY);
    ctx.stroke();
  };

  const stopDrawing = () => {
    setIsDrawing(false);
  };

  const clearSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const preparePrintSignature = () => {
    if (canvasRef.current) {
      const signatureImgData = canvasRef.current.toDataURL('image/png');
      const printSignatureImg = document.getElementById('print-signature-img') as HTMLImageElement;
      const fallbackSig = document.getElementById('fallback-signature');
      if (printSignatureImg && signatureImgData && signatureImgData.length > 100) {
        printSignatureImg.src = signatureImgData;
        printSignatureImg.style.display = 'block';
        if (fallbackSig) fallbackSig.style.display = 'none';
      }
    }
  };

  const handlePrint = async () => {
    await ensureBengaliFontLoaded();
    preparePrintSignature();
    if (printTimerRef.current !== null) {
      window.clearTimeout(printTimerRef.current);
    }
    printTimerRef.current = window.setTimeout(() => {
      printTimerRef.current = null;
      window.print();
    }, 150);
  };

  // PDF Download using html2canvas + jsPDF
  const downloadPDF = async (invoice: Invoice) => {
    const element = document.getElementById('invoice-print-area');
    if (!element) return;
    const taskId = ++pdfTaskIdRef.current;

    try {
      setLoading(true);
      setIsGeneratingPdf(true);
      await ensureBengaliFontLoaded();
      if (pdfTaskIdRef.current !== taskId) return;
      preparePrintSignature();

      const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
        import('html2canvas'),
        import('jspdf'),
        new Promise(resolve => setTimeout(resolve, 250)),
      ]);
      if (pdfTaskIdRef.current !== taskId) return;

      const canvas = await html2canvas(element, {
        scale: 2, // 2x scale for crisp print quality
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
        windowWidth: 794, // Standard A4 pixel width at 96 DPI
        onclone: (clonedDoc) => {
          const scaler = clonedDoc.querySelector('.invoice-preview-scaler') as HTMLElement | null;
          if (scaler) {
            scaler.style.transform = 'none';
            scaler.style.width = '210mm';
          }
          const spacer = clonedDoc.querySelector('.invoice-preview-spacer') as HTMLElement | null;
          if (spacer) {
            spacer.style.width = '210mm';
            spacer.style.height = 'auto';
          }
          sanitizeClonedDomForHtml2Canvas(clonedDoc, 'invoice-print-area');
        }
      });
      if (pdfTaskIdRef.current !== taskId) return;
      
      const imgData = canvas.toDataURL('image/jpeg', 0.98);
      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
      });
      
      const pdfWidth = 210; // A4 width in mm
      const pdfHeight = 297; // A4 height in mm
      const imgHeight = (canvas.height * pdfWidth) / canvas.width;

      if (imgHeight <= pdfHeight) {
        // Fits single page perfectly
        pdf.addImage(imgData, 'JPEG', 0, 0, pdfWidth, imgHeight);
      } else {
        // Multi-page slicing for large order lists
        let heightLeft = imgHeight;
        let position = 0;

        pdf.addImage(imgData, 'JPEG', 0, position, pdfWidth, imgHeight);
        heightLeft -= pdfHeight;

        while (heightLeft > 5) {
          position = heightLeft - imgHeight;
          pdf.addPage();
          pdf.addImage(imgData, 'JPEG', 0, position, pdfWidth, imgHeight);
          heightLeft -= pdfHeight;
        }
      }
      if (pdfTaskIdRef.current !== taskId) return;
      
      pdf.save(`${invoice.invoiceNumber}.pdf`);
      setSuccess('PDF generated and downloaded successfully!');
    } catch (err) {
      if (pdfTaskIdRef.current !== taskId) return;
      console.error('PDF Generation Error:', err);
      setError(`PDF Generation Error: ${err instanceof Error ? err.message : 'Unknown error occurred'}`);
    } finally {
      if (pdfTaskIdRef.current === taskId) {
        setIsGeneratingPdf(false);
        setLoading(false);
      }
    }
  };

  return (
    <div className="sm-page-enter space-y-6">
      {/* Notifications */}
      {error && (
        <div className="flex items-center gap-3 bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] p-4 rounded-2xl border border-[var(--color-danger-border)] animate-fade-in text-sm font-semibold">
          <AlertCircle size={16} className="flex-shrink-0" />
          <p className="flex-1">{error}</p>
          <button onClick={() => setError('')} className="hover:opacity-70 cursor-pointer"><X size={14} /></button>
        </div>
      )}
      {success && (
        <div className="flex items-center gap-3 bg-[var(--color-success-bg)] text-[var(--color-success-text)] p-4 rounded-2xl border border-[var(--color-success-border)] animate-fade-in text-sm font-semibold">
          <CheckCircle size={16} className="flex-shrink-0" />
          <p className="flex-1">{success}</p>
          <button onClick={() => setSuccess('')} className="hover:opacity-70 cursor-pointer"><X size={14} /></button>
        </div>
      )}

      {/* Action Header */}
      <div className="sm-glass-card rounded-3xl p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <span className="text-xs font-mono font-bold text-gold-400 uppercase tracking-widest">Billing Operations</span>
          <h1 className="text-2xl font-black text-[var(--color-text-primary)] mt-1 flex items-center gap-2.5 tracking-tight">
            <Receipt className="text-gold-400" size={24} />
            Invoice Desk
          </h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-1 leading-relaxed">
            Manage auto-generated sub-brand invoices, download official black-and-white print copies, or void transaction receipts.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 shrink-0">
          <div className="bg-[var(--color-surface-muted)]/60 border border-[var(--color-border-primary)] rounded-2xl px-3.5 py-2.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--color-text-muted)] block">Filtered</span>
            <AnimatedNumber value={filteredInvoices.length} className="text-lg font-black text-[var(--color-text-primary)] font-mono" />
          </div>
          <div className="bg-[var(--color-surface-muted)]/60 border border-[var(--color-border-primary)] rounded-2xl px-3.5 py-2.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--color-text-muted)] block">Billed Value</span>
            <AnimatedNumber
              value={roundMoney2(filteredInvoices.filter(i => !i.voided).reduce((s, i) => roundMoney2(s + (i.totalAmount || 0)), 0))}
              prefix="৳"
              className="text-lg font-black text-gold-400 font-mono"
            />
          </div>
          <div className="col-span-2 sm:col-span-1 bg-[var(--color-surface-muted)]/60 border border-[var(--color-border-primary)] rounded-2xl px-3.5 py-2.5">
            <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--color-text-muted)] block">Outstanding</span>
            <AnimatedNumber
              value={roundMoney2(filteredInvoices.filter(i => !i.voided).reduce((s, i) => roundMoney2(s + (i.amountDue || 0)), 0))}
              prefix="৳"
              className="text-lg font-black text-[var(--color-danger-text)] font-mono"
            />
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="sm-glass-card p-4 rounded-3xl space-y-3">
        <div className="flex flex-col md:flex-row items-center gap-3">
          {/* Search Box */}
          <div className="w-full md:flex-1 relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" size={16} />
            <input 
              type="text"
              placeholder="Search by Invoice #, Phone, Name, or Order ID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-2xl py-2.5 pl-10 pr-4 text-sm text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500 transition-colors"
            />
          </div>

          {/* Sub brand Filter */}
          <div className="w-full md:w-44">
            <select
              value={subBrandFilter}
              onChange={(e) => setSubBrandFilter(e.target.value)}
              className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-2xl py-2.5 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 transition-colors"
            >
              <option value="">All Selling Brands</option>
              {filterBrandOptions.map((sb) => (
                <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode}){!sb.active ? ' (Inactive)' : ''}</option>
              ))}
              {isAdminOrSuper && <option value="LEGACY_SAT">Legacy (SAT)</option>}
            </select>
          </div>

          {/* Payment Status Filter */}
          <div className="w-full md:w-44">
            <select
              value={paymentStatusFilter}
              onChange={(e) => setPaymentStatusFilter(e.target.value)}
              className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-2xl py-2.5 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 transition-colors"
            >
              <option value="">All Payment Statuses</option>
              <option value="Paid">Paid</option>
              <option value="Partial">Partial</option>
              <option value="Due">Due</option>
            </select>
          </div>

          {/* Void Status Filter */}
          <div className="w-full md:w-44">
            <select
              value={voidFilter}
              onChange={(e) => setVoidFilter(e.target.value)}
              className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-2xl py-2.5 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 transition-colors"
            >
              <option value="active">Active Invoices</option>
              <option value="voided">Voided Invoices</option>
              <option value="all">All Invoices</option>
            </select>
          </div>

          {/* Sort button */}
          <button
            onClick={() => setSortOrder(prev => prev === 'desc' ? 'asc' : 'desc')}
            className="sm-btn-press p-2.5 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-gold-400 rounded-2xl cursor-pointer transition-colors"
            title="Sort direction"
          >
            <ArrowUpDown size={16} />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-secondary)]">
          <span className="font-semibold text-[var(--color-text-muted)]">Date Range:</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1 px-2.5 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
          />
          <span className="text-[var(--color-text-muted)]">to</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1 px-2.5 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
          />
          {(dateFrom || dateTo) && (
            <button
              type="button"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
              }}
              className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)] text-xs font-semibold cursor-pointer transition-colors"
            >
              Clear Dates
            </button>
          )}
        </div>
      </div>

      {/* Invoices List */}
      <div className="sm-glass-card rounded-3xl overflow-hidden">
        {loading && invoices.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4, 5].map((n) => (
              <div key={n} className="sm-skeleton h-14 w-full rounded-2xl" />
            ))}
          </div>
        ) : filteredInvoices.length === 0 ? (
          <div className="p-12 text-center text-[var(--color-text-muted)] flex flex-col items-center justify-center">
            <div className="w-14 h-14 rounded-2xl bg-[var(--color-surface-muted)]/70 border border-[var(--color-border-primary)] flex items-center justify-center mb-3">
              <Receipt size={26} className="text-gold-400/70" />
            </div>
            <p className="text-sm font-bold text-[var(--color-text-secondary)]">No invoices found matching the current criteria.</p>
            <p className="text-xs text-[var(--color-text-muted)] mt-1">Adjust date filters or search terms to view registers.</p>
          </div>
        ) : (
          <div
            ref={vInvoices.containerRef}
            onScroll={vInvoices.onScroll}
            className={`overflow-x-auto ${vInvoices.isVirtualized ? 'max-h-[620px] overflow-y-auto' : ''}`}
          >
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-[var(--color-table-header-bg)]/95 backdrop-blur-md">
                <tr className="border-b border-[var(--color-border-primary)]">
                  <th className="py-4 px-6 text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Invoice #</th>
                  <th className="py-4 px-6 text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Customer</th>
                  <th className="py-4 px-6 text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Sub-Brand</th>
                  <th className="py-4 px-6 text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Date</th>
                  <th className="py-4 px-6 text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Amount Due</th>
                  <th className="py-4 px-6 text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Total</th>
                  <th className="py-4 px-6 text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Status</th>
                  <th className="py-4 px-6 text-right text-xs font-bold text-[var(--color-table-header-text)] uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-subtle)] text-sm">
                {vInvoices.isVirtualized && vInvoices.topSpacerPx > 0 && (
                  <tr>
                    <td colSpan={8} style={{ height: `${vInvoices.topSpacerPx}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
                {renderedInvoices.map((inv, idx) => (
                  <tr 
                    key={inv.id} 
                    style={{ animationDelay: `${Math.min(idx, 10) * 20}ms` }}
                    className={`sm-stagger-item hover:bg-[var(--color-table-row-hover)] transition-colors ${inv.voided ? 'opacity-65 bg-[var(--color-surface-muted)]/35' : ''}`}
                  >
                    <td className="py-3.5 px-6 font-mono font-bold text-[var(--color-text-primary)]">
                      {inv.invoiceNumber || 'N/A'}
                      {inv.preOrderNumber && (
                        <span className="ml-2 inline-block bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] text-[9px] font-bold px-1.5 py-0.5 rounded-sm uppercase tracking-wide">
                          {inv.preOrderNumber}
                        </span>
                      )}
                      {inv.voided && (
                        <span className="ml-2 inline-block bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] text-[8px] font-bold px-1.5 py-0.5 rounded-sm uppercase tracking-wide">
                          Void
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-6 font-semibold text-[var(--color-text-primary)]">
                      <div>{inv.customerName || 'N/A'}</div>
                      <div className="text-xs text-[var(--color-text-muted)] font-mono">{inv.customerPhone || 'N/A'}</div>
                    </td>
                    <td className="py-3.5 px-6">
                      {(() => {
                        const meta = formatBrandBadgeMeta(inv.subBrand, subBrands, effectiveCompanySettings);
                        return (
                          <span
                            style={meta.badgeStyle}
                            className="inline-block text-[9px] font-mono uppercase px-2 py-0.5 rounded-full font-bold border"
                          >
                            {meta.shortLabel}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="py-3.5 px-6 text-[var(--color-text-muted)] font-mono">
                      {inv.generatedAt ? new Date(inv.generatedAt).toLocaleDateString('en-GB') : 'N/A'}
                    </td>
                    <td className={`py-3.5 px-6 font-mono font-bold ${roundMoney2(inv.amountDue || 0) > 0 && !inv.voided ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-secondary)]'}`}>
                      ৳{roundMoney2(inv.amountDue || 0).toLocaleString()}
                    </td>
                    <td className="py-3.5 px-6 font-mono font-black text-gold-400">
                      ৳{roundMoney2(inv.totalAmount || 0).toLocaleString()}
                    </td>
                    <td className="py-3.5 px-6">
                      <span className={`inline-block text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full border transition-colors ${
                        inv.voided
                          ? 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] border-[var(--color-border-primary)]'
                          : inv.paymentStatus === 'Paid'
                            ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                            : inv.paymentStatus === 'Partial'
                              ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                              : 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]'
                      }`}>
                        {inv.voided ? 'VOIDED' : inv.paymentStatus}
                      </span>
                    </td>
                    <td className="py-3.5 px-6 text-right">
                      <div className="flex justify-end items-center gap-2">
                        <button
                          onClick={() => setSelectedInvoice(inv)}
                          className="sm-btn-press p-1.5 hover:bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] rounded-lg transition-colors cursor-pointer"
                          title="View on screen / print A4"
                        >
                          <FileText size={15} />
                        </button>
                        <button
                          onClick={() => downloadPDF(inv)}
                          disabled={loading}
                          className="sm-btn-press p-1.5 hover:bg-gold-500/15 text-gold-400 hover:text-gold-300 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
                          title="Download PDF"
                        >
                          <Download size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {vInvoices.isVirtualized && vInvoices.bottomSpacerPx > 0 && (
                  <tr>
                    <td colSpan={8} style={{ height: `${vInvoices.bottomSpacerPx}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-3 border-t border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]/50 text-xs text-[var(--color-text-secondary)]">
              <span>
                Showing {pageSizeChoice === 'all' ? `1–${filteredInvoices.length}` : `${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, filteredInvoices.length)}`} of {filteredInvoices.length} loaded
                {totalInvoicesCount > invoices.length ? ` (${totalInvoicesCount} total)` : ''}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={pageSizeChoice}
                  onChange={(e) => {
                    setPageSizeChoice(e.target.value as '25' | '100' | 'all');
                    setCurrentPage(1);
                  }}
                  className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-input-bg)] text-[var(--color-input-text)] text-xs font-semibold cursor-pointer"
                >
                  <option value="25">25 / page</option>
                  <option value="100">100 / page</option>
                  <option value="all">All loaded</option>
                </select>
                {pageSizeChoice !== 'all' && (
                  <>
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer font-semibold hover:bg-[var(--color-surface-card-hover)] transition-colors"
                    >
                      Prev
                    </button>
                    <span className="font-mono font-bold text-[var(--color-text-primary)]">Page {safePage}/{totalPages}</span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer font-semibold hover:bg-[var(--color-surface-card-hover)] transition-colors"
                    >
                      Next
                    </button>
                  </>
                )}
                {hasMoreInvoices && (
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={handleLoadMoreInvoices}
                    className="sm-btn-press px-3 py-1 rounded-lg bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold cursor-pointer disabled:opacity-50 transition-colors"
                  >
                    {loadingMore ? 'Loading...' : 'Load Older (+100)'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Invoice Detail modal - On screen printable view */}
      {selectedInvoice && (
        <SafeModalPortal
          isOpen={Boolean(selectedInvoice)}
          onClose={() => setSelectedInvoice(null)}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[var(--color-overlay)] backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
          onClick={() => setSelectedInvoice(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-glass-card sm-modal-enter rounded-3xl w-full max-w-4xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            {/* Modal Header Controls */}
            <div className="bg-[var(--color-surface-muted)]/75 border-b border-[var(--color-border-primary)] px-6 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-text-primary)] font-mono">Invoice Desk: {selectedInvoice.invoiceNumber}</h3>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">Official A4 Document Copy and Signature Console</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {/* Void action */}
                {!selectedInvoice.voided && (
                  <button
                    onClick={() => {
                      if (!hasVoidPermission()) {
                        setError('You do not have administrative privilege to void invoices.');
                        return;
                      }
                      setShowVoidModal(true);
                    }}
                    className="sm-btn-press flex items-center gap-1.5 bg-[var(--color-danger-bg)] hover:bg-red-500/25 text-[var(--color-danger-text)] text-xs font-bold px-3 py-2 rounded-xl border border-[var(--color-danger-border)] transition-all cursor-pointer"
                  >
                    <Trash2 size={13} />
                    Void Invoice
                  </button>
                )}

                <a
                  href={`${publicVerificationBaseUrl}/?inv=${encodeURIComponent(selectedInvoice.invoiceNumber || selectedInvoice.id || '')}&due=${roundMoney2(selectedInvoice.amountDue ?? Math.max(0, roundMoney2((selectedInvoice.totalAmount || 0) - (selectedInvoice.amountPaid || 0))))}&paid=${roundMoney2(selectedInvoice.amountPaid || 0)}&total=${roundMoney2(selectedInvoice.totalAmount || 0)}&brand=${encodeURIComponent(selectedInvoice.subBrand || '')}&name=${encodeURIComponent(selectedInvoice.customerName || '')}&phone=${encodeURIComponent(selectedInvoice.customerPhone || '')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sm-btn-press flex items-center gap-1.5 bg-[var(--color-success-bg)] hover:bg-emerald-500/25 text-[var(--color-success-text)] text-xs font-bold px-3 py-2 rounded-xl border border-[var(--color-success-border)] shadow-xs transition-all cursor-pointer"
                  title="Open live invoice verification page"
                >
                  <ExternalLink size={14} />
                  <span>Test Vercel Verification Link</span>
                </a>

                <button
                  onClick={handlePrint}
                  className="sm-btn-press flex items-center gap-1.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-xs font-black px-4 py-2 rounded-xl shadow-xs transition-all cursor-pointer"
                >
                  <Printer size={13} />
                  Print Invoice
                </button>

                <button
                  onClick={() => downloadPDF(selectedInvoice)}
                  disabled={loading}
                  className="sm-btn-press flex items-center gap-1.5 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] border border-gold-500/40 text-gold-400 text-xs font-bold px-4 py-2 rounded-xl shadow-xs transition-all cursor-pointer disabled:opacity-50"
                >
                  <Download size={13} />
                  Download PDF
                </button>
                <button
                  onClick={() => {
                    setSelectedInvoice(null);
                    setShowVoidModal(false);
                  }}
                  className="p-2 hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] rounded-xl transition-all cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Modal Content - scrollable */}
            <div className="flex-1 p-3 sm:p-6 overflow-y-auto overflow-x-hidden space-y-6">
              
              {/* Void Badge Indicator */}
              {selectedInvoice.voided && (
                <div className="bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] p-4 rounded-2xl flex items-start gap-3">
                  <ShieldAlert className="text-[var(--color-danger-text)] flex-shrink-0 mt-0.5" size={18} />
                  <div>
                    <h4 className="text-sm font-bold uppercase tracking-wider">This Invoice Has Been VOIDED</h4>
                    <p className="text-xs leading-relaxed mt-1 opacity-90">
                      <strong>Void Reason:</strong> {selectedInvoice.voidedReason || 'N/A'} <br />
                      <strong>Voided By:</strong> {selectedInvoice.voidedBy || 'System'} | <strong>Voided At:</strong> {new Date(selectedInvoice.voidedAt || 0).toLocaleString()}
                    </p>
                  </div>
                </div>
              )}

              {/* On-screen signature pad component (for interactive signing before PDF generate) */}
              {!selectedInvoice.voided && (
                <div className="sm-glass-card p-4 rounded-3xl space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-black text-[var(--color-text-primary)] flex items-center gap-1.5">
                        <Eraser size={14} className="text-gold-400" />
                        Interactive Digital Signature Pad
                      </h4>
                      <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">Optionally draw the operator/approver signature here. It will render onto the bottom of the PDF before download.</p>
                    </div>
                    <button 
                      onClick={clearSignature}
                      className="sm-btn-press text-xs font-bold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] flex items-center gap-1 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] rounded-lg py-1.5 px-3 transition-all cursor-pointer"
                    >
                      Clear Pad
                    </button>
                  </div>

                  <div className="flex justify-center">
                    <canvas 
                      ref={canvasRef}
                      width={600}
                      height={140}
                      onMouseDown={startDrawing}
                      onMouseMove={draw}
                      onMouseUp={stopDrawing}
                      onMouseLeave={stopDrawing}
                      onTouchStart={startDrawing}
                      onTouchMove={draw}
                      onTouchEnd={stopDrawing}
                      className="bg-[#ffffff] border-2 border-dashed border-gold-500/45 rounded-xl cursor-crosshair max-w-full"
                      style={{ height: '100px', width: '400px' }}
                    />
                  </div>
                </div>
              )}

              {/* A4 PRINT CONTAINER (STRICT HIGH-CONTRAST MONOCHROME / HEX BRAND ACCENT FOR PERFECT A4 PRINTING) */}
              {(() => {
                const subBrandInfo = getSubBrandCompanyInfo(selectedInvoice.subBrand, effectiveCompanySettings, subBrands);
                const brandAccentHex = sanitizeHexColor(subBrandInfo.accentColor, '#0F172A');
                const relatedOrder = selectedInvoice.orderId ? orders.find(o => o.id === selectedInvoice.orderId) : null;
                const itemSubtotal = roundMoney2(
                  (selectedInvoice.items || []).reduce(
                    (acc, item) => roundMoney2(acc + roundMoney2((item.qty || 0) * (item.unitPrice || 0))),
                    0
                  )
                );
                const discountAmt = roundMoney2((selectedInvoice.discountAmount ?? relatedOrder?.discountAmount ?? 0) || 0);
                const shippingAmt = roundMoney2((selectedInvoice.shippingCharge ?? relatedOrder?.shippingCharge ?? 0) || 0);
                const grandTotal = Math.max(0, roundMoney2(itemSubtotal - discountAmt + shippingAmt));

                // Financial settlement calculation:
                const rawPaidAmt = roundMoney2((selectedInvoice.amountPaid ?? relatedOrder?.amountPaid ?? 0) || 0);
                const calculatedDue = Math.max(0, roundMoney2(grandTotal - rawPaidAmt));
                const isPaidStatus = selectedInvoice.paymentStatus === 'Paid' && calculatedDue === 0;
                const paidAmt = isPaidStatus ? grandTotal : rawPaidAmt;
                const dueAmt = isPaidStatus ? 0 : roundMoney2((selectedInvoice.amountDue ?? calculatedDue) || 0);
                const isCOD = dueAmt > 0;

                // Helper for clean SKU lookup
                const getCleanSku = (item: any) => {
                  const matchedProd = products.find(p => p.id === item.productId);
                  if (matchedProd?.sku) return matchedProd.sku;
                  if (matchedProd?.barcodeValue) return matchedProd.barcodeValue;
                  // Construct a clean, meaningful SKU format: BRAND-NAME-VAR
                  const namePart = (item.productName || 'ITM').replace(/[^a-zA-Z0-9]/g, '').substring(0, 4).toUpperCase();
                  const varPart = (item.variantLabel || 'STD').replace(/[^a-zA-Z0-9]/g, '').substring(0, 4).toUpperCase() || 'STD';
                  return `${selectedInvoice.subBrand}-${namePart}-${varPart}`;
                };

                return (
                  <div
                    ref={invoicePreviewContainerRef}
                    className="w-full overflow-x-hidden flex justify-center"
                  >
                    <div
                      className="invoice-preview-spacer relative shrink-0"
                      style={{
                        width: previewScale < 1 ? `${Math.round(A4_PREVIEW_WIDTH_PX * previewScale)}px` : '210mm',
                        height: previewScale < 1 ? `${Math.ceil(previewNaturalHeight * previewScale)}px` : 'auto',
                      }}
                    >
                      <div
                        className="invoice-preview-scaler"
                        style={{
                          width: '210mm',
                          transform: previewScale < 1 ? `scale(${previewScale})` : 'none',
                          transformOrigin: 'top left',
                        }}
                      >
                  <div 
                    ref={invoicePrintAreaRef}
                    className="bg-[#ffffff] max-w-[210mm] mx-auto min-h-[297mm] text-[#111111] font-sans relative overflow-hidden box-border shadow-md" 
                    id="invoice-print-area" 
                    style={{ width: '210mm', minHeight: '297mm', boxSizing: 'border-box' }}
                  >
                    {/* Locally bundled Noto Sans Bengali + offline A4 print style */}
                    <style dangerouslySetInnerHTML={{__html: `
                      @page {
                        size: A4 portrait;
                        margin: 0;
                      }
                      #invoice-print-area { 
                        font-family: ${BENGALI_FONT_FAMILY}; 
                        color: #0f172a;
                        background-color: #ffffff;
                        width: 210mm;
                        min-height: 297mm;
                      }
                      .cursive-font { font-family: 'Segoe Script', 'Brush Script MT', 'Apple Chancery', cursive; }
                      .serif-font { font-family: Georgia, 'Times New Roman', Times, serif; }
                      @media print {
                        html, body {
                          width: 210mm !important;
                          height: 297mm !important;
                          margin: 0 !important;
                          padding: 0 !important;
                          background: #ffffff !important;
                        }
                        .invoice-preview-spacer {
                          width: 210mm !important;
                          height: auto !important;
                          overflow: visible !important;
                        }
                        .invoice-preview-scaler {
                          transform: none !important;
                          width: 210mm !important;
                        }
                        #invoice-print-area { 
                          box-shadow: none !important; 
                          margin: 0 auto !important; 
                          width: 210mm !important; 
                          min-height: 297mm !important;
                          max-width: 210mm !important;
                          padding: 10mm 12mm !important;
                        }
                      }
                    `}} />

                    <div className="p-8 space-y-4 font-bold text-[#0f172a]">
                      {/* 1. HEADER & BRAND IDENTITY */}
                      <div
                        className="flex justify-between items-start pb-4 border-b-2"
                        style={{ borderBottomColor: brandAccentHex }}
                      >
                        {/* Left: Brand Logo & Details */}
                        <div className="flex gap-4 items-center">
                          <div
                            className="w-16 h-16 bg-[#ffffff] border-2 rounded-xl flex items-center justify-center p-1 overflow-hidden shrink-0 shadow-xs"
                            style={{ borderColor: brandAccentHex }}
                          >
                            <img 
                              src={getImageUrl(subBrandInfo.logoUrl, { width: 240 })} 
                              alt={subBrandInfo.companyName} 
                              crossOrigin="anonymous"
                              className="w-full h-full object-contain"
                              onError={(e) => {
                                e.currentTarget.onerror = null;
                                e.currentTarget.src = getImageUrl(getBrandLogo(selectedInvoice.subBrand, undefined, subBrands), { width: 240 });
                              }}
                            />
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <h1 className="text-2xl font-black text-[#0f172a] m-0 tracking-tight uppercase">
                                {subBrandInfo.companyName}
                              </h1>
                              <span
                                className="text-[10px] text-[#ffffff] font-black px-2 py-0.5 rounded-sm uppercase tracking-wider"
                                style={{ backgroundColor: brandAccentHex }}
                              >
                                {subBrandInfo.isLegacySat ? 'Legacy (SAT)' : subBrandInfo.shortCode}
                              </span>
                            </div>
                            {subBrandInfo.showParentCreditLine && subBrandInfo.parentCreditLine && (
                              <p className="text-[10px] text-[#475569] mt-0.5 font-bold uppercase tracking-wide">
                                {subBrandInfo.parentCreditLine}
                              </p>
                            )}
                            <p className="text-[#1e293b] text-xs mt-0.5 font-bold">{subBrandInfo.tagline}</p>
                            
                            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#0f172a]">
                              <div className="flex items-center gap-1.5 font-bold">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
                                <span className="font-bold">{subBrandInfo.address}</span>
                              </div>
                              <div className="flex items-center gap-1.5 font-bold">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>
                                <span className="font-black text-[#0f172a]">{subBrandInfo.phone}</span>
                              </div>
                              <div className="flex items-center gap-1.5 font-bold">
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>
                                <span className="font-bold">{subBrandInfo.email}</span>
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Right: Invoice Label & Official Brand Contact */}
                        <div className="text-right flex flex-col items-end shrink-0">
                          <div className="text-3xl font-black text-[#0f172a] tracking-tight">INVOICE</div>
                          <div className="text-[10px] font-black text-[#334155] uppercase tracking-widest mt-0.5">
                            Customer Copy
                          </div>
                          <div
                            className="mt-2 text-[#ffffff] text-[11px] font-black px-3 py-1 rounded-lg flex items-center gap-1.5 shadow-xs"
                            style={{ backgroundColor: brandAccentHex }}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>
                            <span>{subBrandInfo.email}</span>
                          </div>
                        </div>
                      </div>

                      {/* 2. INVOICE META STRIP */}
                      <div className="bg-[#f8fafc] border-2 border-[#94a3b8] rounded-xl overflow-hidden shadow-xs">
                        <div className="bg-[#0f172a] text-[#ffffff] px-4 py-2 flex justify-between items-center text-xs font-black">
                          <span className="tracking-wide">INVOICE #{selectedInvoice.invoiceNumber || 'N/A'}</span>
                          <span className="text-[#e2e8f0] font-bold">
                            {selectedInvoice.preOrderNumber ? `Pre-Order Ref: ${selectedInvoice.preOrderNumber} | ` : ''}
                            Order Ref: {selectedInvoice.orderId ? selectedInvoice.orderId.substring(0, 10) : 'N/A'}
                          </span>
                        </div>
                        <div className="p-3 grid grid-cols-4 gap-3 text-xs divide-x-2 divide-[#cbd5e1]">
                          <div className="pr-2">
                            <div className="text-[10px] text-[#475569] font-black uppercase tracking-wider mb-0.5">Invoice Date</div>
                            <div className="font-black text-[#0f172a]">
                              {selectedInvoice.generatedAt ? new Date(selectedInvoice.generatedAt).toLocaleDateString('en-GB') : new Date().toLocaleDateString('en-GB')}
                            </div>
                          </div>
                          <div className="px-3">
                            <div className="text-[10px] text-[#475569] font-black uppercase tracking-wider mb-0.5">Customer ID</div>
                            <div className="font-black text-[#0f172a] truncate">{selectedInvoice.customerId || 'CUS-0001'}</div>
                          </div>
                          <div className="px-3">
                            <div className="text-[10px] text-[#475569] font-black uppercase tracking-wider mb-0.5">Courier Partner</div>
                            <div className="font-black text-[#0f172a] truncate">{selectedInvoice.courier || relatedOrder?.courier || 'Direct Dispatch'}</div>
                          </div>
                          <div className="pl-3">
                            <div className="text-[10px] text-[#475569] font-black uppercase tracking-wider mb-0.5">Payment Terms</div>
                            <div className="font-black text-[#0f172a]">
                              {isCOD ? (paidAmt > 0 ? `Partial COD (৳${paidAmt} Paid)` : 'Cash on Delivery (COD)') : 'Paid in Advance'}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* 3. OPTIMIZED CUSTOMER & DELIVERY INFORMATION */}
                      <div className="border-2 border-[#94a3b8] rounded-xl overflow-hidden shadow-xs">
                        <div className="bg-[#e2e8f0] px-4 py-1.5 border-b-2 border-[#94a3b8] flex items-center justify-between">
                          <div className="text-[11px] font-black text-[#0f172a] uppercase tracking-wider flex items-center gap-1.5">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                            Customer & Delivery Information
                          </div>
                          <div className="text-[10px] font-black text-[#0f172a] uppercase">
                            Sales Channel: {relatedOrder?.salesChannel || 'Direct'}
                          </div>
                        </div>
                        <div className="p-3.5 grid grid-cols-2 gap-4 text-xs">
                          {/* Left: Customer Info */}
                          <div className="border-r-2 border-[#cbd5e1] pr-3 space-y-1.5">
                            <div className="text-[10px] font-black text-[#475569] uppercase tracking-wider">Bill To Customer:</div>
                            <div className="font-black text-base text-[#0f172a]">{selectedInvoice.customerName}</div>
                            <div className="text-xs font-black text-[#0f172a] flex items-center gap-1">
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>
                              {selectedInvoice.customerPhone}
                            </div>
                            <div className="text-[11px] font-bold text-[#334155]">
                              Sub-Brand Preference: <strong className="text-[#0f172a] font-black">{selectedInvoice.subBrand}</strong>
                            </div>
                          </div>

                          {/* Right: Shipping Address & Landmark */}
                          <div className="space-y-1.5">
                            <div className="text-[10px] font-black text-[#475569] uppercase tracking-wider">Ship To Destination:</div>
                            <div className="text-xs text-[#0f172a] font-bold leading-relaxed">
                              {relatedOrder?.deliveryAddress || 'Direct Store Delivery / In-person Pickup'}
                            </div>
                            {selectedInvoice.courierTrackingNumber && (
                              <div className="text-[11px] text-[#0f172a] font-black mt-1 bg-[#e2e8f0] px-2.5 py-0.5 rounded border border-[#94a3b8] inline-block">
                                Tracking No: {selectedInvoice.courierTrackingNumber}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* 4. ITEMS TABLE (CLEAN MEANINGFUL SKU & VARIANTS) */}
                      <div className="w-full text-xs rounded-xl overflow-hidden border-2 border-[#94a3b8] shadow-xs">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-[#0f172a] text-[#ffffff]">
                              <th className="py-2.5 px-3 font-black w-10 text-center uppercase text-[10px] tracking-wider">SL</th>
                              <th className="py-2.5 px-3 font-black uppercase text-[10px] tracking-wider">Item Description</th>
                              <th className="py-2.5 px-3 font-black uppercase text-[10px] tracking-wider w-36">SKU / Code</th>
                              <th className="py-2.5 px-3 font-black text-center w-14 uppercase text-[10px] tracking-wider">Qty</th>
                              <th className="py-2.5 px-3 font-black text-right w-24 uppercase text-[10px] tracking-wider">Unit Price</th>
                              <th className="py-2.5 px-3 font-black text-right w-24 uppercase text-[10px] tracking-wider">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y-2 divide-[#cbd5e1]">
                            {(selectedInvoice.items || []).map((item, idx) => {
                              const qty = item?.qty || 0;
                              const unitPrice = item?.unitPrice || 0;
                              const total = roundMoney2(qty * unitPrice);
                              return (
                                <tr key={idx} style={{ backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                                  <td className="py-2.5 px-3 text-center text-xs font-black text-[#0f172a]">{idx + 1}</td>
                                  <td className="py-2.5 px-3">
                                    <div>
                                      <div className="font-black text-[#0f172a] text-xs leading-tight">{item?.productName || 'Product Item'}</div>
                                      {item?.variantLabel && (
                                        <div className="text-[10px] text-[#334155] font-bold mt-0.5">
                                          Variant: {item.variantLabel}
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <span className="font-mono font-black text-[11px] text-[#0f172a] bg-[#e2e8f0] px-1.5 py-0.5 rounded border border-[#cbd5e1]">
                                      {getCleanSku(item)}
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-center font-black text-[#0f172a] text-xs">{qty}</td>
                                  <td className="py-2.5 px-3 text-right text-xs font-bold text-[#0f172a]">৳{unitPrice.toLocaleString()}</td>
                                  <td className="py-2.5 px-3 text-right font-black text-[#0f172a] text-xs">৳{total.toLocaleString()}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* 5. FINANCIAL LEDGER & TOTALS */}
                      <div className="flex justify-between items-start pt-1 gap-4">
                        {/* Left: Terms & Ledger if any */}
                        <div className="flex-1 space-y-3">
                          {relatedOrder?.paymentHistory && relatedOrder.paymentHistory.length > 0 && (
                            <div className="border-2 border-[#94a3b8] rounded-xl p-2.5 bg-[#f8fafc]">
                              <div className="text-[10px] text-[#0f172a] font-black uppercase mb-1 flex items-center justify-between">
                                <span>Advance Payment Record</span>
                                <span className="text-[#047857] font-black">Received: ৳{paidAmt.toLocaleString()}</span>
                              </div>
                              <table className="w-full text-left text-[10px]">
                                <thead>
                                  <tr className="border-b-2 border-[#cbd5e1] text-[#0f172a]">
                                    <th className="pb-1 font-black">Date</th>
                                    <th className="pb-1 font-black">Method</th>
                                    <th className="pb-1 font-black text-right">Amount</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {relatedOrder.paymentHistory.map((ph, idx) => (
                                    <tr key={idx} className="border-b border-[#e2e8f0] last:border-0 font-bold">
                                      <td className="py-0.5 text-[#0f172a] font-bold">{new Date(ph.date).toLocaleDateString('en-GB')}</td>
                                      <td className="py-0.5 text-[#0f172a] font-bold">{ph.label || ph.method}</td>
                                      <td className="py-0.5 text-[#047857] font-black text-right">৳{ph.amount.toLocaleString()}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}

                          <div className="border-2 border-[#94a3b8] rounded-xl p-2.5 bg-[#ffffff] space-y-1">
                            <div className="text-[10px] text-[#0f172a] font-black uppercase mb-0.5">Terms & Return Policy</div>
                            <div className="text-[10px] text-[#1e293b] font-bold leading-relaxed">
                              {subBrandInfo.invoiceTerms}
                            </div>
                            {subBrandInfo.warrantyPolicyText && (
                              <div className="text-[10px] text-[#334155] font-semibold leading-relaxed pt-1 border-t border-[#e2e8f0]">
                                <strong className="text-[#0f172a]">Warranty:</strong> {subBrandInfo.warrantyPolicyText}
                              </div>
                            )}
                            {subBrandInfo.invoiceFooterNote && (
                              <div className="text-[10px] text-[#475569] italic leading-relaxed">
                                {subBrandInfo.invoiceFooterNote}
                              </div>
                            )}
                          </div>

                          {/* 6. AUTHENTIC OFFICIAL STAMP & SIGNATURE */}
                          <div className="pt-2 flex items-center justify-between">
                            {/* Official Digital Seal */}
                            <div className="border-2 border-dashed border-[#0f172a] rounded-full w-24 h-24 flex flex-col items-center justify-center p-1 text-center select-none rotate-[-6deg] opacity-95 shrink-0 bg-[#ffffff]">
                              <div className="text-[7px] font-black tracking-tighter uppercase text-[#0f172a]">
                                {subBrandInfo.companyName}
                              </div>
                              <div className="my-0.5 text-[#0f172a]">
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>
                              </div>
                              <div className="text-[7px] font-black tracking-wider uppercase bg-[#0f172a] text-[#ffffff] px-1.5 py-0.2 rounded-xs">
                                OFFICIAL SEAL
                              </div>
                              <div className="text-[7px] text-[#0f172a] mt-0.5 font-black">VERIFIED & AUTH</div>
                            </div>

                            {/* Authorised Signature Line */}
                            <div className="w-48 text-center relative">
                              <div className="mb-1 h-12 flex items-end justify-center relative">
                                <img 
                                  id="print-signature-img" 
                                  alt="Signature preview" 
                                  crossOrigin="anonymous"
                                  className="h-11 object-contain hidden relative z-10" 
                                  style={{ mixBlendMode: 'multiply' }}
                                />
                                <div className="cursive-font text-2xl font-bold text-[#0f172a]" id="fallback-signature">
                                  {subBrandInfo.companyName}
                                </div>
                              </div>
                              <div className="border-t-2 border-[#0f172a] pt-1 text-[10px] font-black text-[#0f172a] uppercase tracking-wider">
                                Authorised Signatory
                              </div>
                              <div className="text-[9px] text-[#0f172a] font-bold">{subBrandInfo.companyName} Accounts</div>
                            </div>
                          </div>
                        </div>
                        
                        {/* Right: Totals Box & COD Highlight */}
                        <div className="w-72 space-y-2">
                          <div className="p-3 bg-[#f8fafc] rounded-xl border-2 border-[#94a3b8] space-y-1.5 text-xs shadow-xs">
                            <div className="flex justify-between">
                              <span className="text-[#334155] font-bold">Subtotal</span>
                              <span className="text-[#0f172a] font-black">৳{itemSubtotal.toLocaleString()}</span>
                            </div>
                            {discountAmt > 0 && (
                              <div className="flex justify-between text-[#047857]">
                                <span className="font-bold">Discount</span>
                                <span className="font-black">-৳{discountAmt.toLocaleString()}</span>
                              </div>
                            )}
                            {shippingAmt > 0 && (
                              <div className="flex justify-between text-[#0f172a]">
                                <span className="font-bold">Shipping Charge</span>
                                <span className="font-black">+৳{shippingAmt.toLocaleString()}</span>
                              </div>
                            )}
                            <div className="flex justify-between border-t-2 border-[#cbd5e1] pt-1.5 font-black text-[#0f172a]">
                              <span>Net Grand Total</span>
                              <span className="text-sm font-black">৳{grandTotal.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between text-[#047857] font-black border-t-2 border-[#cbd5e1] pt-1.5">
                              <span>Total Paid / Advance</span>
                              <span>৳{paidAmt.toLocaleString()}</span>
                            </div>
                            <div className="flex justify-between items-center text-[#dc2626] font-black text-sm border-t-2 border-[#cbd5e1] pt-1.5">
                              <span>Balance Due</span>
                              <span className="text-base">৳{dueAmt.toLocaleString()}</span>
                            </div>
                          </div>

                          {/* COD Highlight Banner (Crucial for Rider / Delivery) */}
                          <div className={`p-3 rounded-xl font-black text-center border-2 ${
                            dueAmt > 0 
                              ? 'bg-[#0f172a] text-[#ffffff] border-[#0f172a]' 
                              : 'bg-[#ecfdf5] text-[#047857] border-[#059669]'
                          }`}>
                            <div className="text-[10px] uppercase font-black tracking-wider opacity-90">
                              {dueAmt > 0 ? 'Amount to Collect on Delivery (COD)' : 'Payment Status'}
                            </div>
                            <div className="text-xl mt-0.5 font-black tracking-tight">
                              {dueAmt > 0 ? `৳${dueAmt.toLocaleString()}` : 'FULL PAYMENT RECEIVED'}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* 7. BOTTOM: PAYMENT METHODS, SCAN-TO-VERIFY QR, & APPRECIATION */}
                      <div className="pt-2 flex justify-between items-end gap-4 border-t-2 border-[#0f172a]">
                        <div className="bg-[#0f172a] rounded-xl p-3.5 flex-1 flex justify-between items-center text-[#ffffff] shadow-xs">
                          <div className="space-y-1.5">
                            <div className="text-[10px] uppercase font-black text-[#cbd5e1] tracking-wider">
                              Official Payment Channels
                            </div>
                            <div className="space-y-1 text-xs text-[#f1f5f9] font-bold">
                              <div className="flex items-center gap-2">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="2" y="5" width="20" height="14" rx="2"></rect><line x1="2" y1="10" x2="22" y2="10"></line></svg>
                                <span>bKash / Nagad (Personal/Merchant): <strong className="text-[#ffffff] font-black ml-1">{subBrandInfo.bkashNagadPhone}</strong></span>
                              </div>
                              <div className="flex items-center gap-2">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                                <span>Bank Transfer: <strong className="text-[#ffffff] font-black ml-1">{subBrandInfo.bankDetails}</strong></span>
                              </div>
                            </div>
                            <div className="text-[9px] text-[#cbd5e1] font-bold italic pt-1 border-t border-[#334155]">
                              Please WhatsApp payment receipt to: <strong className="text-[#ffffff] font-black">{subBrandInfo.whatsappContact}</strong>
                            </div>
                          </div>
                          
                          {/* DYNAMIC QR CODE WITH CLEAR SCAN CAPTION */}
                          {(() => {
                            const invCode = selectedInvoice.invoiceNumber || selectedInvoice.id || '';
                            const totalAmount = roundMoney2(selectedInvoice.totalAmount || 0);
                            const amountPaid = roundMoney2(selectedInvoice.amountPaid || 0);
                            const dueVal = roundMoney2((selectedInvoice.amountDue ?? Math.max(0, roundMoney2(totalAmount - amountPaid))) || 0);
                            const paidVal = amountPaid;
                            const brandCode = selectedInvoice.subBrand || 'GZ';
                            
                            // Domain target: Use configured publicAppUrl with current origin fallback
                            const qrUrl = `${publicVerificationBaseUrl}/?inv=${encodeURIComponent(invCode)}&d=${dueVal}&p=${paidVal}&t=${totalAmount}&b=${encodeURIComponent(brandCode)}&bn=${encodeURIComponent(subBrandInfo.companyName)}`;

                            return (
                              <a 
                                href={qrUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="bg-[#ffffff] p-2 rounded-xl flex flex-col items-center gap-1 shrink-0 ml-3 shadow-md border border-slate-200 cursor-pointer hover:ring-2 hover:ring-emerald-500 transition-all no-underline"
                                title="Click to test live verification page on Vercel"
                              >
                                <div className="bg-[#ffffff] p-1 rounded-lg flex items-center justify-center">
                                  <LazyQRCodeSVG 
                                    value={qrUrl} 
                                    size={96} 
                                    level="M" 
                                    includeMargin={true}
                                    fgColor="#000000"
                                    bgColor="#ffffff"
                                  />
                                </div>
                                <div className="text-[8px] font-black text-[#0f172a] uppercase tracking-wider text-center leading-none">
                                  Scan to Verify
                                </div>
                              </a>
                            );
                          })()}
                        </div>

                        {/* Thank You Note */}
                        <div className="text-right w-44 shrink-0 pb-1">
                          <div className="cursive-font text-3xl font-bold text-[#0f172a] leading-none mb-1">Thank you!</div>
                          <div className="text-[10px] font-black text-[#0f172a] uppercase tracking-wider">
                            For your trust & support
                          </div>
                        </div>
                      </div>

                    </div>
                  </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

      {/* Void Reason Dialog Modal */}
      {showVoidModal && (
        <SafeModalPortal
          isOpen={showVoidModal}
          onClose={() => setShowVoidModal(false)}
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[100] bg-[var(--color-overlay)] backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowVoidModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-glass-card sm-modal-enter rounded-3xl w-full max-w-md p-6 shadow-2xl space-y-4"
          >
            <div className="flex justify-between items-center pb-3 border-b border-[var(--color-border-primary)]">
              <h3 className="text-sm font-bold text-[var(--color-text-primary)] uppercase tracking-tight flex items-center gap-1.5">
                <ShieldAlert className="text-[var(--color-danger-text)]" size={16} />
                Void Invoice Audit Entry
              </h3>
              <button onClick={() => setShowVoidModal(false)} className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"><X size={16} /></button>
            </div>
            
            <p className="text-sm text-[var(--color-text-secondary)] leading-relaxed">
              This action is immutable. Voiding this invoice will log your operator profile, flag this invoice number as "VOIDED" in the public ledger, and allow the Order Desk to generate a fresh replacement invoice.
            </p>

            <div className="space-y-1.5">
              <label className="block text-sm font-semibold text-[var(--color-text-secondary)]">Reason for Voiding *</label>
              <textarea
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="e.g., Major correction needed, Customer modified ordered item sizes/quantities..."
                rows={3}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-[var(--color-danger-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)]"
              />
            </div>

            <div className="flex gap-2 justify-end pt-2">
              <button
                onClick={() => setShowVoidModal(false)}
                className="py-2 px-4 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] text-sm font-bold rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleVoidInvoice}
                className="sm-btn-press py-2 px-5 bg-red-600 hover:bg-red-700 text-white text-sm font-bold rounded-xl shadow-md cursor-pointer transition-colors"
              >
                Confirm Void Status
              </button>
            </div>
          </div>
        </div>
        </SafeModalPortal>
      )}

    </div>
  );
}
