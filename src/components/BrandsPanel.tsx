import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  Download,
  Edit3,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { Brand, Category, Product, SubBrand, UserProfile } from '../types';
import { imgUrl } from '../utils/imgUrl';
import {
  BRANDS_REFRESH_COOLDOWN_MS,
  BrandMetrics,
  BrandSortOption,
  BrandWritePayload,
  MAX_BRAND_NAME_LENGTH,
  buildBrandWritePayload,
  collectExtraBrandSubBrandCodes,
  computeBrandMetricsMap,
  computeBrandsSummary,
  filterAndSortBrands,
  formatBrandCountLabel,
  formatBrandNumber,
  getBrandInitials,
  getBrandPermissions,
  getBrandsRefreshCooldownSec,
  getMainCategoryOptions,
  isSystemNoBrand,
  validateBrandInput,
} from '../utils/brandsManagement';
import SafeModalPortal from './SafeModalPortal';
import { Button, FormField, Input, useToast } from '../design-system';

export interface BrandsPanelProps {
  brands: Brand[];
  categories: Category[];
  loadedProducts: Product[];
  activeSellingSubBrands: SubBrand[];
  defaultSellingSubBrand: string;
  user: UserProfile | null;
  loading?: boolean;
  error?: string | null;
  onRefresh: () => Promise<void>;
  onCreateBrand: (payload: BrandWritePayload) => Promise<Brand>;
  onUpdateBrand: (id: string, payload: BrandWritePayload) => Promise<void>;
  onDeleteBrand: (id: string, name: string) => Promise<void>;
  onExportCsv: () => void | Promise<void>;
  onViewBrandProducts?: (brandName: string) => void;
}

interface BrandLogoAvatarProps {
  name: string;
  logoUrl?: string;
  sizeClass?: string;
}

const BrandLogoAvatar: React.FC<BrandLogoAvatarProps> = ({
  name,
  logoUrl,
  sizeClass = 'w-10 h-10',
}) => {
  const trimmed = String(logoUrl || '').trim();
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [trimmed]);

  if (trimmed && !imgFailed) {
    return (
      <div
        className={`${sizeClass} rounded-xl border border-[var(--color-border-primary)] bg-white p-1 flex items-center justify-center shrink-0 overflow-hidden`}
      >
        <img
          src={imgUrl(trimmed, 'thumb')}
          alt={name || 'Brand'}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-contain"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] font-extrabold text-xs tracking-wide flex items-center justify-center shrink-0 select-none`}
      aria-hidden="true"
    >
      {getBrandInitials(name)}
    </div>
  );
};

interface DeleteBrandTarget {
  brand: Brand;
  metrics: BrandMetrics;
}

export const BrandsPanel: React.FC<BrandsPanelProps> = ({
  brands,
  categories,
  loadedProducts,
  activeSellingSubBrands,
  defaultSellingSubBrand,
  user,
  loading = false,
  error = null,
  onRefresh,
  onCreateBrand,
  onUpdateBrand,
  onDeleteBrand,
  onExportCsv,
  onViewBrandProducts,
}) => {
  const toast = useToast();
  const permissions = useMemo(() => getBrandPermissions(user), [user]);

  // Toolbar state (client-side over already-loaded data)
  const [search, setSearch] = useState('');
  const [subBrandFilter, setSubBrandFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState<BrandSortOption>('name_asc');
  const [hasOutOfStockOnly, setHasOutOfStockOnly] = useState(false);
  const [emptyOnly, setEmptyOnly] = useState(false);

  // Refresh guard & local error
  const [refreshing, setRefreshing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Create / Edit Modal state
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [editingBrand, setEditingBrand] = useState<Brand | null>(null);
  const [formName, setFormName] = useState('');
  const [formLogoUrl, setFormLogoUrl] = useState('');
  const [formSubBrands, setFormSubBrands] = useState<string[]>([]);
  const [formCategories, setFormCategories] = useState<string[]>([]);
  const [categorySearch, setCategorySearch] = useState('');
  const [formAttempted, setFormAttempted] = useState(false);
  const [formSubmitError, setFormSubmitError] = useState('');
  const [savingForm, setSavingForm] = useState(false);
  const saveGuardRef = useRef(false);
  const formNameInputRef = useRef<HTMLInputElement | null>(null);

  // Delete Modal state
  const [deleteTarget, setDeleteTarget] = useState<DeleteBrandTarget | null>(null);
  const [deleteAckChecked, setDeleteAckChecked] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const deleteGuardRef = useRef(false);

  useEffect(() => {
    if (!lastRefreshAt) {
      setCooldownSec(0);
      return;
    }
    const tick = () => {
      setCooldownSec(
        getBrandsRefreshCooldownSec(lastRefreshAt, Date.now(), BRANDS_REFRESH_COOLDOWN_MS)
      );
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [lastRefreshAt]);

  const { metricsById, hasProductData } = useMemo(
    () => computeBrandMetricsMap(brands, loadedProducts),
    [brands, loadedProducts]
  );

  const summary = useMemo(
    () => computeBrandsSummary(brands, metricsById),
    [brands, metricsById]
  );

  const extraSubBrandCodes = useMemo(
    () => collectExtraBrandSubBrandCodes(brands, activeSellingSubBrands),
    [brands, activeSellingSubBrands]
  );

  const displayedBrands = useMemo(
    () =>
      filterAndSortBrands({
        brands,
        metricsById,
        search,
        subBrandFilter,
        hasOutOfStockOnly,
        emptyOnly,
        sortBy,
      }),
    [brands, metricsById, search, subBrandFilter, hasOutOfStockOnly, emptyOnly, sortBy]
  );

  const allCategoryOptions = useMemo(
    () => getMainCategoryOptions(categories, formCategories),
    [categories, formCategories]
  );

  const filteredCategoryOptions = useMemo(() => {
    const q = categorySearch.trim().toLowerCase();
    if (!q) return allCategoryOptions;
    return allCategoryOptions.filter((c) => c.toLowerCase().includes(q));
  }, [allCategoryOptions, categorySearch]);

  const liveFormValidation = useMemo(
    () =>
      validateBrandInput({
        rawName: formName,
        rawLogoUrl: formLogoUrl,
        existingBrands: brands,
        editingBrandId: editingBrand?.id || null,
      }),
    [formName, formLogoUrl, brands, editingBrand?.id]
  );

  const inlineNameWarning = useMemo(() => {
    if (!formName.trim() && !formAttempted) return '';
    if (liveFormValidation.isDuplicate || (formName.trim() && liveFormValidation.nameError)) {
      return liveFormValidation.nameError || '';
    }
    if (formAttempted && liveFormValidation.nameError) {
      return liveFormValidation.nameError;
    }
    return '';
  }, [formName, formAttempted, liveFormValidation]);

  const isFiltered = Boolean(
    search.trim() || subBrandFilter !== 'ALL' || hasOutOfStockOnly || emptyOnly
  );
  const effectiveLoading = loading || refreshing;
  const effectiveError = localError || error;

  const triggerGuardedRefresh = async () => {
    const remaining = getBrandsRefreshCooldownSec(
      lastRefreshAt,
      Date.now(),
      BRANDS_REFRESH_COOLDOWN_MS
    );
    if (remaining > 0) {
      toast.info(`অনুগ্রহ করে ${formatBrandNumber(remaining)} সেকেন্ড পর আবার রিফ্রেশ করুন।`);
      return;
    }
    setLastRefreshAt(Date.now());
    setCooldownSec(Math.ceil(BRANDS_REFRESH_COOLDOWN_MS / 1000));
    setLocalError(null);
    setRefreshing(true);
    try {
      await onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'ব্র্যান্ড তালিকা লোড করা যায়নি।';
      setLocalError(msg);
    } finally {
      setRefreshing(false);
    }
  };

  const handleExport = async () => {
    if (exportingCsv || brands.length === 0) return;
    setExportingCsv(true);
    try {
      await onExportCsv();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'CSV এক্সপোর্ট করা যায়নি।';
      toast.error(msg);
    } finally {
      setExportingCsv(false);
    }
  };

  const resetFilters = () => {
    setSearch('');
    setSubBrandFilter('ALL');
    setHasOutOfStockOnly(false);
    setEmptyOnly(false);
  };

  const openCreateModal = () => {
    if (!permissions.canWrite) return;
    setEditingBrand(null);
    setFormName('');
    setFormLogoUrl('');
    setFormSubBrands(defaultSellingSubBrand ? [defaultSellingSubBrand] : []);
    setFormCategories([]);
    setCategorySearch('');
    setFormAttempted(false);
    setFormSubmitError('');
    setIsFormModalOpen(true);
    window.setTimeout(() => formNameInputRef.current?.focus(), 60);
  };

  const openEditModal = (brand: Brand) => {
    if (!permissions.canWrite) return;
    setEditingBrand(brand);
    setFormName(brand.name || '');
    setFormLogoUrl(brand.logoUrl || '');
    setFormSubBrands(Array.isArray(brand.associatedSubBrands) ? [...brand.associatedSubBrands] : []);
    setFormCategories(
      Array.isArray(brand.associatedCategories) ? [...brand.associatedCategories] : []
    );
    setCategorySearch('');
    setFormAttempted(false);
    setFormSubmitError('');
    setIsFormModalOpen(true);
    window.setTimeout(() => formNameInputRef.current?.focus(), 60);
  };

  const closeFormModal = () => {
    if (savingForm) return;
    setIsFormModalOpen(false);
    setEditingBrand(null);
    setFormSubmitError('');
    setFormAttempted(false);
  };

  const toggleSubBrandChip = (code: string) => {
    setFormSubBrands((prev) =>
      prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code]
    );
  };

  const toggleCategoryChip = (categoryName: string) => {
    setFormCategories((prev) =>
      prev.includes(categoryName)
        ? prev.filter((item) => item !== categoryName)
        : [...prev, categoryName]
    );
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canWrite) return;
    if (saveGuardRef.current || savingForm) return;

    setFormAttempted(true);
    setFormSubmitError('');

    const validation = validateBrandInput({
      rawName: formName,
      rawLogoUrl: formLogoUrl,
      existingBrands: brands,
      editingBrandId: editingBrand?.id || null,
    });

    if (!validation.valid) {
      setFormSubmitError(validation.nameError || validation.logoError || 'তথ্য সঠিকভাবে লিখুন।');
      return;
    }

    const payload = buildBrandWritePayload({
      rawName: formName,
      rawLogoUrl: formLogoUrl,
      associatedSubBrands: formSubBrands,
      associatedCategories: formCategories,
      isEdit: Boolean(editingBrand),
      previousLogoUrl: editingBrand?.logoUrl,
    });

    saveGuardRef.current = true;
    setSavingForm(true);

    try {
      if (editingBrand) {
        await onUpdateBrand(editingBrand.id, payload);
        toast.success(`"${payload.name}" ব্র্যান্ড আপডেট হয়েছে।`);
      } else {
        await onCreateBrand(payload);
        toast.success(`"${payload.name}" ব্র্যান্ড তৈরি হয়েছে।`);
      }
      setIsFormModalOpen(false);
      setEditingBrand(null);
      setFormAttempted(false);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : editingBrand
          ? 'ব্র্যান্ড আপডেট করা যায়নি।'
          : 'ব্র্যান্ড তৈরি করা যায়নি।';
      setFormSubmitError(msg);
    } finally {
      setSavingForm(false);
      saveGuardRef.current = false;
    }
  };

  const openDeleteModal = (brand: Brand, metrics: BrandMetrics) => {
    if (!permissions.canWrite) return;
    if (isSystemNoBrand(brand.name)) {
      toast.info('সিস্টেম ব্র্যান্ড ("No Brand") মুছে ফেলা যাবে না।');
      return;
    }
    setDeleteTarget({ brand, metrics });
    setDeleteAckChecked(false);
    setDeleteError('');
  };

  const closeDeleteModal = () => {
    if (deletingId) return;
    setDeleteTarget(null);
    setDeleteAckChecked(false);
    setDeleteError('');
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !permissions.canWrite) return;
    if (isSystemNoBrand(deleteTarget.brand.name)) return;
    if (deleteTarget.metrics.totalProducts > 0 && !deleteAckChecked) return;
    if (deleteGuardRef.current || deletingId) return;

    deleteGuardRef.current = true;
    setDeletingId(deleteTarget.brand.id);
    setDeleteError('');

    try {
      await onDeleteBrand(deleteTarget.brand.id, deleteTarget.brand.name);
      toast.success(`"${deleteTarget.brand.name}" ব্র্যান্ড মুছে ফেলা হয়েছে।`);
      setDeleteTarget(null);
      setDeleteAckChecked(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'ব্র্যান্ড মুছে ফেলা যায়নি।';
      setDeleteError(msg);
    } finally {
      setDeletingId(null);
      deleteGuardRef.current = false;
    }
  };

  const requiresAckOnDelete = Boolean(
    deleteTarget && deleteTarget.metrics.totalProducts > 0
  );

  return (
    <div className="space-y-4">
      {/* Header + Primary Actions (Single Column) */}
      <div className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)] flex items-center justify-center shrink-0">
              <Tag size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-extrabold text-[var(--color-text-primary)] tracking-tight">
                  Brands
                </h2>
                <span className="text-xs font-semibold tabular-nums text-[var(--color-text-muted)]">
                  · {formatBrandCountLabel(brands.length, 'টি ব্র্যান্ড')}
                </span>
              </div>
              <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                ক্যাটালগের ব্র্যান্ড, সংশ্লিষ্ট সেলিং ডিভিশন ও ক্যাটাগরি পরিচালনা করুন।
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={triggerGuardedRefresh}
              disabled={effectiveLoading}
              leftIcon={
                <RefreshCw
                  size={15}
                  className={
                    effectiveLoading ? 'animate-spin motion-reduce:animate-none' : ''
                  }
                />
              }
              className="!h-[38px] !px-3.5 whitespace-nowrap shrink-0"
              aria-label="ব্র্যান্ড তালিকা রিফ্রেশ করুন"
              title={
                cooldownSec > 0
                  ? `${formatBrandNumber(cooldownSec)} সেকেন্ড পর আবার রিফ্রেশ করা যাবে`
                  : 'ব্র্যান্ড তালিকা রিফ্রেশ করুন'
              }
            >
              {cooldownSec > 0
                ? `রিফ্রেশ (${formatBrandNumber(cooldownSec)}s)`
                : 'রিফ্রেশ'}
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={handleExport}
              isLoading={exportingCsv}
              disabled={exportingCsv || brands.length === 0}
              leftIcon={<Download size={15} />}
              className="!h-[38px] !px-3.5 whitespace-nowrap shrink-0"
              title="CSV ফাইলে ব্র্যান্ড ও স্টক তালিকা ডাউনলোড করুন"
            >
              CSV Export
            </Button>

            {permissions.canWrite && (
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={openCreateModal}
                leftIcon={<Plus size={15} />}
                className="!h-[38px] !px-4 whitespace-nowrap shrink-0"
              >
                নতুন ব্র্যান্ড
              </Button>
            )}
          </div>
        </div>

        {/* Summary Metrics Strip (Unboxed Stat Cells) */}
        <div className="mt-4 pt-4 border-t border-[var(--color-border-subtle)] grid grid-cols-3 gap-3 sm:gap-6">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
              মোট ব্র্যান্ড
            </p>
            <p className="text-lg sm:text-xl font-extrabold tabular-nums text-[var(--color-text-primary)] mt-0.5">
              {formatBrandNumber(summary.totalBrands)}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!hasProductData && summary.emptyBrandsCount === 0) return;
              setEmptyOnly((prev) => !prev);
              setHasOutOfStockOnly(false);
            }}
            className="text-left group cursor-pointer focus:outline-hidden"
            title="পণ্যহীন ব্র্যান্ড ফিল্টার করুন"
          >
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] group-hover:text-[var(--color-text-primary)] transition-colors">
              পণ্যহীন ব্র্যান্ড
            </p>
            <p
              className={`text-lg sm:text-xl font-extrabold tabular-nums mt-0.5 ${
                emptyOnly
                  ? 'text-[var(--color-warning-text)] underline underline-offset-4'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {formatBrandNumber(summary.emptyBrandsCount)}
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!hasProductData && summary.outOfStockBrandsCount === 0) return;
              setHasOutOfStockOnly((prev) => !prev);
              setEmptyOnly(false);
            }}
            className="text-left group cursor-pointer focus:outline-hidden"
            title="স্টক-শেষ পণ্য থাকা ব্র্যান্ড ফিল্টার করুন"
          >
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] group-hover:text-[var(--color-text-primary)] transition-colors">
              স্টক-শেষ পণ্যসহ
            </p>
            <p
              className={`text-lg sm:text-xl font-extrabold tabular-nums mt-0.5 ${
                hasOutOfStockOnly
                  ? 'text-rose-600 dark:text-rose-400 underline underline-offset-4'
                  : summary.outOfStockBrandsCount > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {formatBrandNumber(summary.outOfStockBrandsCount)}
            </p>
          </button>
        </div>

        {!permissions.canWrite && (
          <p className="mt-3 pt-2.5 border-t border-[var(--color-border-subtle)] text-xs text-[var(--color-text-muted)]">
            আপনার অ্যাকাউন্ট থেকে ব্র্যান্ড তালিকা দেখা ও CSV এক্সপোর্ট করা যাবে; নতুন ব্র্যান্ড তৈরি, এডিট বা মুছে ফেলা শুধু Admin / Super Admin করতে পারবেন।
          </p>
        )}
      </div>

      {/* Toolbar: Search, Sub-Brand Filter, Sort, Quick Filter Toggles */}
      <div className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-3.5 sm:p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          {/* Search */}
          <div className="md:col-span-5 relative">
            <Search
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ব্র্যান্ড বা ক্যাটাগরি দিয়ে খুঁজুন..."
              aria-label="ব্র্যান্ড বা ক্যাটাগরি দিয়ে খুঁজুন"
              className="w-full pl-9 pr-8 py-2 text-sm bg-[var(--color-input-bg)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] border border-[var(--color-input-border)] rounded-xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="খোঁজার লেখা মুছুন"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Sub-Brand Filter */}
          <div className="md:col-span-3">
            <select
              value={subBrandFilter}
              onChange={(e) => setSubBrandFilter(e.target.value)}
              aria-label="সেলিং ডিভিশন ফিল্টার"
              className="w-full py-2 px-3 text-sm font-medium bg-[var(--color-surface-card)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] rounded-xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 cursor-pointer"
            >
              <option value="ALL">সব ডিভিশন</option>
              {activeSellingSubBrands.map((sb) => (
                <option key={sb.shortCode} value={sb.shortCode}>
                  {sb.name} ({sb.shortCode})
                </option>
              ))}
              {extraSubBrandCodes.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>

          {/* Sort */}
          <div className="md:col-span-4 flex items-center gap-2">
            <div className="relative flex-1">
              <ArrowUpDown
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none"
              />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as BrandSortOption)}
                aria-label="ব্র্যান্ড সাজানোর ধরন"
                className="w-full pl-8 pr-3 py-2 text-sm font-medium bg-[var(--color-surface-card)] text-[var(--color-text-primary)] border border-[var(--color-border-primary)] rounded-xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 cursor-pointer"
              >
                <option value="name_asc">নাম (A–Z)</option>
                <option value="most_products">সবচেয়ে বেশি পণ্য</option>
                <option value="most_stock">সবচেয়ে বেশি স্টক</option>
                <option value="most_out_of_stock">স্টক-শেষ বেশি আগে</option>
              </select>
            </div>
          </div>
        </div>

        {/* Filter Toggles + Result Count */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setHasOutOfStockOnly((prev) => !prev);
                setEmptyOnly(false);
              }}
              aria-pressed={hasOutOfStockOnly}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                hasOutOfStockOnly
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:bg-[var(--color-surface-muted)]'
              }`}
            >
              স্টক-শেষ পণ্যসহ ({formatBrandNumber(summary.outOfStockBrandsCount)})
            </button>

            <button
              type="button"
              onClick={() => {
                setEmptyOnly((prev) => !prev);
                setHasOutOfStockOnly(false);
              }}
              aria-pressed={emptyOnly}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                emptyOnly
                  ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                  : 'bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:bg-[var(--color-surface-muted)]'
              }`}
            >
              পণ্যহীন ব্র্যান্ড ({formatBrandNumber(summary.emptyBrandsCount)})
            </button>

            {isFiltered && (
              <button
                type="button"
                onClick={resetFilters}
                className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-[var(--color-danger-bg)] cursor-pointer transition-colors"
              >
                ফিল্টার মুছুন
              </button>
            )}
          </div>

          <p className="text-xs text-[var(--color-text-muted)] tabular-nums">
            {isFiltered
              ? `মোট ${formatBrandNumber(brands.length)}টির মধ্যে ${formatBrandNumber(
                  displayedBrands.length
                )}টি ব্র্যান্ড দেখাচ্ছে`
              : `মোট ${formatBrandNumber(displayedBrands.length)}টি ব্র্যান্ড`}
          </p>
        </div>

        {!hasProductData && brands.length > 0 && (
          <p className="text-[11px] text-[var(--color-text-muted)] pt-1 border-t border-[var(--color-border-subtle)]">
            বর্তমানে মেমোরিতে থাকা পণ্যের ডেটা অনুযায়ী হিসাব দেখানো হচ্ছে (কোনো অতিরিক্ত সার্ভার রিড ছাড়াই)।
          </p>
        )}
      </div>

      {/* Error State Banner */}
      {effectiveError && (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-sm text-[var(--color-danger-text)]">
            <AlertTriangle size={17} className="shrink-0 mt-0.5" />
            <span className="font-medium">{effectiveError}</span>
          </div>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={triggerGuardedRefresh}
            disabled={effectiveLoading}
          >
            <RefreshCw size={13} />
            <span>আবার চেষ্টা করুন</span>
          </Button>
        </div>
      )}

      {/* Content Area: Loading Skeleton / Empty / Cards Grid */}
      {effectiveLoading && brands.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-4 space-y-3 animate-pulse motion-reduce:animate-none"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[var(--color-surface-muted)]" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-4 w-32 rounded bg-[var(--color-surface-muted)]" />
                  <div className="h-3 w-20 rounded bg-[var(--color-surface-muted)]" />
                </div>
              </div>
              <div className="h-3 w-3/4 rounded bg-[var(--color-surface-muted)]" />
              <div className="h-8 w-full rounded bg-[var(--color-surface-muted)]" />
            </div>
          ))}
        </div>
      ) : displayedBrands.length === 0 ? (
        <div className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] px-6 py-12 text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl mx-auto bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] flex items-center justify-center">
            <Layers size={20} />
          </div>
          {brands.length === 0 ? (
            <>
              <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
                এখনো কোনো ব্র্যান্ড যোগ করা হয়নি
              </h3>
              <p className="text-xs text-[var(--color-text-muted)] max-w-md mx-auto">
                {permissions.canWrite
                  ? 'ক্যাটালগে পণ্য সাজাতে উপরে "নতুন ব্র্যান্ড" বাটনে ক্লিক করে প্রথম ব্র্যান্ডটি তৈরি করুন।'
                  : 'এখনো কোনো ব্র্যান্ড নিবন্ধিত নেই।'}
              </p>
              {permissions.canWrite && (
                <div className="pt-1">
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    onClick={openCreateModal}
                    leftIcon={<Plus size={15} />}
                    className="whitespace-nowrap"
                  >
                    নতুন ব্র্যান্ড যোগ করুন
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
                ফিল্টারের সাথে কোনো ব্র্যান্ড মেলেনি
              </h3>
              <p className="text-xs text-[var(--color-text-muted)]">
                অন্য নাম, ডিভিশন বা ফিল্টার দিয়ে খুঁজে দেখুন।
              </p>
              <div className="pt-1">
                <Button type="button" variant="secondary" size="sm" onClick={resetFilters}>
                  ফিল্টার মুছুন
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {displayedBrands.map((brand) => {
            const m = metricsById[brand.id] || {
              totalProducts: 0,
              totalUnits: 0,
              inStockCount: 0,
              outOfStockCount: 0,
            };
            const isSystem = isSystemNoBrand(brand.name);
            const cats = Array.isArray(brand.associatedCategories)
              ? brand.associatedCategories.filter(Boolean)
              : [];
            const visibleCats = cats.slice(0, 2);
            const extraCatCount = Math.max(0, cats.length - 2);
            const extraCatTitle = cats.slice(2).join(', ');
            const subBrandCodes = Array.isArray(brand.associatedSubBrands)
              ? brand.associatedSubBrands.filter(Boolean)
              : [];

            return (
              <article
                key={brand.id}
                className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-4 flex flex-col justify-between gap-3 transition-colors hover:border-amber-500/40"
              >
                <div className="space-y-2.5">
                  {/* Top Row: Logo + Name + Sub-brand tags */}
                  <div className="flex items-start gap-3 min-w-0">
                    <BrandLogoAvatar name={brand.name} logoUrl={brand.logoUrl} />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3
                          className="text-sm font-extrabold text-[var(--color-text-primary)] truncate"
                          title={brand.name}
                        >
                          {brand.name}
                        </h3>
                        {isSystem && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] border border-[var(--color-border-subtle)] shrink-0">
                            সিস্টেম
                          </span>
                        )}
                      </div>

                      {subBrandCodes.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          {subBrandCodes.map((code) => (
                            <span
                              key={code}
                              className="text-[10px] font-mono font-bold uppercase px-1.5 py-0.5 rounded bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border border-[var(--color-border-subtle)]"
                            >
                              {code}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Categories line (first 2 + "+N") */}
                  {cats.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {visibleCats.map((cat) => (
                        <span
                          key={cat}
                          className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] max-w-full break-words leading-snug"
                          title={cat}
                        >
                          {cat}
                        </span>
                      ))}
                      {extraCatCount > 0 && (
                        <span
                          className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] shrink-0"
                          title={extraCatTitle}
                        >
                          +{formatBrandNumber(extraCatCount)}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Compact 1-Line Metrics + Actions Footer */}
                <div className="pt-2.5 border-t border-[var(--color-border-subtle)] space-y-2.5">
                  <p className="text-xs font-semibold tabular-nums text-[var(--color-text-secondary)] flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span className="text-[var(--color-text-primary)]">
                      {formatBrandCountLabel(m.totalProducts, 'পণ্য')}
                    </span>
                    <span aria-hidden="true" className="text-[var(--color-text-muted)]">
                      ·
                    </span>
                    <span>{formatBrandCountLabel(m.totalUnits, 'ইউনিট')}</span>
                    <span aria-hidden="true" className="text-[var(--color-text-muted)]">
                      ·
                    </span>
                    <span
                      className={
                        m.inStockCount > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-[var(--color-text-muted)]'
                      }
                    >
                      ✓ {formatBrandNumber(m.inStockCount)} স্টকে
                    </span>
                    <span aria-hidden="true" className="text-[var(--color-text-muted)]">
                      ·
                    </span>
                    <span
                      className={
                        m.outOfStockCount > 0
                          ? 'text-rose-600 dark:text-rose-400 font-bold'
                          : 'text-[var(--color-text-muted)]'
                      }
                    >
                      ⚠ {formatBrandNumber(m.outOfStockCount)} শেষ
                    </span>
                  </p>

                  <div className="flex items-center justify-between gap-2">
                    {onViewBrandProducts ? (
                      <button
                        type="button"
                        onClick={() => onViewBrandProducts(brand.name)}
                        className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                      >
                        <ExternalLink size={13} />
                        <span>পণ্য দেখুন</span>
                      </button>
                    ) : (
                      <span />
                    )}

                    {permissions.canWrite && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(brand)}
                          className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                          aria-label={`${brand.name} এডিট করুন`}
                        >
                          <Edit3 size={13} />
                          <span>এডিট</span>
                        </button>

                        <button
                          type="button"
                          disabled={isSystem || deletingId === brand.id}
                          onClick={() => openDeleteModal(brand, m)}
                          title={
                            isSystem
                              ? 'সিস্টেম ব্র্যান্ড মুছা যাবে না'
                              : `${brand.name} মুছুন`
                          }
                          aria-label={`${brand.name} মুছুন`}
                          className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg border transition-colors ${
                            isSystem
                              ? 'border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] opacity-55 cursor-not-allowed'
                              : 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:brightness-95 cursor-pointer'
                          }`}
                        >
                          {deletingId === brand.id ? (
                            <Loader2
                              size={13}
                              className="animate-spin motion-reduce:animate-none"
                            />
                          ) : (
                            <Trash2 size={13} />
                          )}
                          <span>মুছুন</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Centered Create / Edit Brand Modal */}
      <SafeModalPortal
        isOpen={isFormModalOpen}
        onClose={closeFormModal}
        disableClose={savingForm}
        fallbackTitle="ব্র্যান্ড ফর্ম দেখানো যায়নি"
      >
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 animate-fadeIn"
          role="dialog"
          aria-modal="true"
          aria-labelledby="brand-form-modal-title"
        >
          {/* Blurred Dark Backdrop */}
          <div
            className="fixed inset-0 bg-[#070b16]/68 backdrop-blur-xs transition-opacity"
            onClick={closeFormModal}
          />

          {/* Centered Glass Card */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="sm-modal-enter relative z-10 w-full max-w-[560px] max-h-[88vh] bg-[var(--color-surface-card)] backdrop-blur-xl border border-[var(--color-border-primary)] rounded-2xl shadow-[var(--shadow-dropdown)] overflow-hidden flex flex-col"
          >
            {/* Sticky Modal Header */}
            <div className="px-5 py-4 border-b border-[var(--color-border-subtle)] flex items-start justify-between gap-3 shrink-0 bg-[var(--glass-bg)]">
              <div className="min-w-0">
                <h3
                  id="brand-form-modal-title"
                  className="text-base font-extrabold text-[var(--color-text-primary)] font-display"
                >
                  {editingBrand ? 'ব্র্যান্ড এডিট করুন' : 'নতুন ব্র্যান্ড তৈরি করুন'}
                </h3>
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                  {editingBrand
                    ? 'ব্র্যান্ডের নাম, লোগো, ডিভিশন বা সংশ্লিষ্ট ক্যাটাগরি পরিবর্তন করুন।'
                    : 'নতুন ব্র্যান্ডের তথ্য লিখে সংরক্ষণ করুন।'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeFormModal}
                disabled={savingForm}
                aria-label="বন্ধ করুন"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="flex flex-col flex-1 min-h-0">
              {/* Scrollable Middle Body */}
              <div className="p-5 overflow-y-auto flex-1 space-y-4 scrollbar-thin">
                {/* Brand Name */}
                <FormField
                  label="ব্র্যান্ডের নাম"
                  required
                  error={inlineNameWarning || undefined}
                >
                  <Input
                    ref={formNameInputRef}
                    placeholder="যেমন: Anker, Baseus, Ugreen"
                    value={formName}
                    maxLength={MAX_BRAND_NAME_LENGTH + 20}
                    onChange={(e) => {
                      setFormName(e.target.value);
                      if (formSubmitError) setFormSubmitError('');
                    }}
                    disabled={savingForm}
                    error={Boolean(inlineNameWarning)}
                  />
                  {editingBrand &&
                    formName.trim() &&
                    formName.trim() !== editingBrand.name && (
                      <p className="text-[11px] text-[var(--color-warning-text)] mt-1">
                        নাম বদলালে শুধু ব্র্যান্ড তালিকা আপডেট হবে; পুরোনো পণ্যের গায়ে লেখা আগের ব্র্যান্ড নাম স্বয়ংক্রিয়ভাবে বদলাবে না।
                      </p>
                    )}
                </FormField>

                {/* Logo URL + Live Preview */}
                <div>
                  <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1.5">
                    লোগো ইমেজ URL (ঐচ্ছিক)
                  </label>
                  <div className="flex items-center gap-3">
                    <BrandLogoAvatar
                      name={formName || editingBrand?.name || 'BR'}
                      logoUrl={formLogoUrl}
                      sizeClass="w-11 h-11"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="relative">
                        <ImageIcon
                          size={14}
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none"
                        />
                        <input
                          type="url"
                          value={formLogoUrl}
                          onChange={(e) => {
                            setFormLogoUrl(e.target.value);
                            if (formSubmitError) setFormSubmitError('');
                          }}
                          disabled={savingForm}
                          placeholder="https://example.com/logo.png"
                          className="w-full pl-8 pr-8 py-2 text-xs font-mono bg-[var(--color-input-bg)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] border border-[var(--color-input-border)] rounded-xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                        />
                        {formLogoUrl && (
                          <button
                            type="button"
                            onClick={() => setFormLogoUrl('')}
                            aria-label="লোগো URL মুছুন"
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                      {liveFormValidation.logoError && (
                        <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                          {liveFormValidation.logoError}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Associated Selling Sub-Brands */}
                <div>
                  <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1.5">
                    সংশ্লিষ্ট সেলিং ডিভিশন
                  </label>
                  {activeSellingSubBrands.length === 0 ? (
                    <p className="text-xs text-[var(--color-text-muted)]">
                      কোনো সক্রিয় সেলিং ডিভিশন পাওয়া যায়নি।
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {activeSellingSubBrands.map((brandMeta) => {
                        const code = brandMeta.shortCode;
                        const selected = formSubBrands.includes(code);
                        return (
                          <button
                            key={code}
                            type="button"
                            disabled={savingForm}
                            onClick={() => toggleSubBrandChip(code)}
                            aria-pressed={selected}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-[var(--color-warning-text)]'
                                : 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card)]'
                            }`}
                          >
                            {selected && <Check size={12} className="shrink-0" />}
                            <span>
                              {brandMeta.name} ({code})
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Searchable Multi-Select Category Chip Picker */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-bold text-[var(--color-text-secondary)]">
                      সংশ্লিষ্ট ক্যাটাগরি ({formatBrandNumber(formCategories.length)}টি নির্বাচিত)
                    </label>
                    {formCategories.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFormCategories([])}
                        disabled={savingForm}
                        className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                      >
                        সব মুছুন
                      </button>
                    )}
                  </div>

                  <div className="relative">
                    <Search
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none"
                    />
                    <input
                      type="text"
                      value={categorySearch}
                      onChange={(e) => setCategorySearch(e.target.value)}
                      disabled={savingForm}
                      placeholder="ক্যাটাগরি খুঁজুন..."
                      className="w-full pl-8 pr-8 py-2 text-xs bg-[var(--color-input-bg)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] border border-[var(--color-input-border)] rounded-xl focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                    />
                    {categorySearch && (
                      <button
                        type="button"
                        onClick={() => setCategorySearch('')}
                        aria-label="ক্যাটাগরি সার্চ মুছুন"
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  {allCategoryOptions.length === 0 ? (
                    <p className="text-xs text-[var(--color-text-muted)]">
                      কোনো মূল ক্যাটাগরি পাওয়া যায়নি।
                    </p>
                  ) : filteredCategoryOptions.length === 0 ? (
                    <p className="text-xs text-[var(--color-text-muted)] py-1">
                      "{categorySearch}" নামে কোনো ক্যাটাগরি মেলেনি।
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {filteredCategoryOptions.map((catName) => {
                        const selected = formCategories.includes(catName);
                        return (
                          <button
                            key={catName}
                            type="button"
                            disabled={savingForm}
                            onClick={() => toggleCategoryChip(catName)}
                            aria-pressed={selected}
                            title={catName}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer max-w-full text-left leading-snug break-words ${
                              selected
                                ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-[var(--color-warning-text)]'
                                : 'bg-[var(--color-surface-muted)] border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card)]'
                            }`}
                          >
                            {selected && <Check size={12} className="shrink-0" />}
                            <span className="line-clamp-2 break-words">{catName}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {formSubmitError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs font-semibold text-[var(--color-danger-text)] flex items-start gap-2"
                  >
                    <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                    <span>{formSubmitError}</span>
                  </div>
                )}
              </div>

              {/* Sticky Footer */}
              <div className="px-5 py-3.5 border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-secondary)]/55 flex items-center justify-end gap-2.5 shrink-0">
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  onClick={closeFormModal}
                  disabled={savingForm}
                  className="whitespace-nowrap shrink-0"
                >
                  বাতিল
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  isLoading={savingForm}
                  disabled={savingForm || !liveFormValidation.valid}
                  className="whitespace-nowrap shrink-0"
                >
                  {editingBrand ? 'পরিবর্তন সংরক্ষণ করুন' : 'ব্র্যান্ড তৈরি করুন'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      </SafeModalPortal>

      {/* Centered Delete Confirmation Modal */}
      <SafeModalPortal
        isOpen={Boolean(deleteTarget)}
        onClose={closeDeleteModal}
        disableClose={Boolean(deletingId)}
        fallbackTitle="ব্র্যান্ড মোছার ডায়ালগ দেখানো যায়নি"
      >
        {deleteTarget && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 animate-fadeIn"
            role="dialog"
            aria-modal="true"
            aria-labelledby="brand-delete-modal-title"
          >
            {/* Blurred Dark Backdrop */}
            <div
              className="fixed inset-0 bg-[#070b16]/68 backdrop-blur-xs transition-opacity"
              onClick={closeDeleteModal}
            />

            {/* Centered Glass Card */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="sm-modal-enter relative z-10 w-full max-w-md max-h-[88vh] bg-[var(--color-surface-card)] backdrop-blur-xl border border-[var(--color-border-primary)] rounded-2xl shadow-[var(--shadow-dropdown)] overflow-hidden flex flex-col"
            >
              {/* Sticky Header */}
              <div className="px-5 py-4 border-b border-[var(--color-border-subtle)] flex items-start justify-between gap-3 shrink-0 bg-[var(--glass-bg)]">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] flex items-center justify-center shrink-0">
                    <Trash2 size={17} />
                  </div>
                  <div className="min-w-0">
                    <h3
                      id="brand-delete-modal-title"
                      className="text-base font-extrabold text-[var(--color-text-primary)] font-display"
                    >
                      ব্র্যান্ড মুছে ফেলবেন?
                    </h3>
                    <p className="text-xs text-[var(--color-text-muted)] mt-0.5 break-words">
                      "{deleteTarget.brand.name}" ব্র্যান্ড তালিকা থেকে মুছে যাবে।
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeDeleteModal}
                  disabled={Boolean(deletingId)}
                  aria-label="বন্ধ করুন"
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Scrollable Middle Body */}
              <div className="p-5 overflow-y-auto flex-1 space-y-4 scrollbar-thin">
                {requiresAckOnDelete ? (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3.5 text-xs text-[var(--color-danger-text)] space-y-1.5">
                      <p className="font-bold flex items-center gap-1.5">
                        <AlertTriangle size={14} className="shrink-0" />
                        <span>
                          এই ব্র্যান্ডটি এখন{' '}
                          {formatBrandCountLabel(deleteTarget.metrics.totalProducts, 'টি পণ্যে')}{' '}
                          ব্যবহৃত আছে
                        </span>
                      </p>
                      <p className="leading-relaxed">
                        ব্র্যান্ডটি মুছে ফেললে পুরোনো পণ্যের গায়ে লেখা "{deleteTarget.brand.name}" নামটি আগের মতোই থেকে যাবে; তবে নতুন পণ্য যোগ বা ফিল্টার করার তালিকায় এই ব্র্যান্ড আর দেখাবে না।
                      </p>
                    </div>

                    <label className="flex items-start gap-2.5 text-xs font-semibold text-[var(--color-text-primary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={deleteAckChecked}
                        onChange={(e) => setDeleteAckChecked(e.target.checked)}
                        disabled={Boolean(deletingId)}
                        className="mt-0.5 rounded border-[var(--color-border-primary)] text-rose-600 focus:ring-rose-500"
                      />
                      <span>আমি বুঝেছি এবং এই ব্র্যান্ডটি মুছে ফেলতে চাই।</span>
                    </label>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
                    এই ব্র্যান্ডের অধীনে লোড করা কোনো সক্রিয় পণ্য নেই। মুছে ফেললে এটি আর নির্বাচন করা যাবে না।
                  </p>
                )}

                {deleteError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs font-semibold text-[var(--color-danger-text)]"
                  >
                    {deleteError}
                  </div>
                )}
              </div>

              {/* Sticky Footer */}
              <div className="px-5 py-3.5 border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-secondary)]/55 flex items-center justify-end gap-2.5 shrink-0">
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  onClick={closeDeleteModal}
                  disabled={Boolean(deletingId)}
                  className="whitespace-nowrap shrink-0"
                >
                  বাতিল
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="md"
                  isLoading={deletingId === deleteTarget.brand.id}
                  disabled={
                    Boolean(deletingId) ||
                    (requiresAckOnDelete && !deleteAckChecked)
                  }
                  onClick={handleConfirmDelete}
                  leftIcon={<Trash2 size={14} />}
                  className="whitespace-nowrap shrink-0"
                >
                  হ্যাঁ, মুছে ফেলুন
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
};

export default BrandsPanel;
