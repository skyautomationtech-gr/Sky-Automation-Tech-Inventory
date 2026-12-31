import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Filter,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Ruler,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Product, ProductColor, ProductModel, UserProfile } from '../types';
import {
  ATTRIBUTES_REFRESH_COOLDOWN_MS,
  AttributeDisplayItem,
  AttributeSort,
  AttributeTab,
  MAX_ATTRIBUTE_NAME_LENGTH,
  buildAttributeAddInputName,
  computeAttributeUsageReport,
  filterAndSortAttributes,
  formatAttributeCount,
  getAttributePermissions,
  getAttributesRefreshCooldownSec,
  resolveColorSwatch,
  validateNewAttributeName,
} from '../utils/productAttributes';
import SafeModalPortal from './SafeModalPortal';
import { Button, Input, useToast } from '../design-system';

export interface AttributesPanelProps {
  productColors: ProductColor[];
  productModels: ProductModel[];
  /** Already-loaded in-memory products (ZERO new Firestore reads). */
  loadedProducts: Product[];
  user: UserProfile | null;
  loading?: boolean;
  error?: string | null;
  onRefresh: () => Promise<void>;
  onAddColor: (name: string) => Promise<ProductColor>;
  onDeleteColor: (id: string, name: string) => Promise<void>;
  onAddModel: (name: string) => Promise<ProductModel>;
  onDeleteModel: (id: string, name: string) => Promise<void>;
}

interface DeleteModalTarget {
  tab: AttributeTab;
  id: string;
  name: string;
  usageCount: number | null;
}

export const AttributesPanel: React.FC<AttributesPanelProps> = ({
  productColors,
  productModels,
  loadedProducts,
  user,
  loading = false,
  error = null,
  onRefresh,
  onAddColor,
  onDeleteColor,
  onAddModel,
  onDeleteModel,
}) => {
  const toast = useToast();
  const permissions = useMemo(() => getAttributePermissions(user), [user]);

  const [activeTab, setActiveTab] = useState<AttributeTab>('colors');
  const [newName, setNewName] = useState('');
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState(false);
  const addGuardRef = useRef(false);
  const addInputRef = useRef<HTMLInputElement | null>(null);

  const [recentlyAddedId, setRecentlyAddedId] = useState<string | null>(null);
  const recentTimerRef = useRef<number | null>(null);

  // Toolbar filters (client-side only)
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<AttributeSort>('name_asc');
  const [unusedOnly, setUnusedOnly] = useState(false);

  // Refresh guard & local error
  const [refreshing, setRefreshing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);

  // Centered delete confirmation modal state + double-click guard
  const [deleteTarget, setDeleteTarget] = useState<DeleteModalTarget | null>(null);
  const [deleteAckChecked, setDeleteAckChecked] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const deleteGuardRef = useRef(false);

  useEffect(() => {
    return () => {
      if (recentTimerRef.current !== null) {
        window.clearTimeout(recentTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!lastRefreshAt) {
      setCooldownSec(0);
      return;
    }
    const tick = () => {
      setCooldownSec(
        getAttributesRefreshCooldownSec(lastRefreshAt, Date.now(), ATTRIBUTES_REFRESH_COOLDOWN_MS)
      );
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [lastRefreshAt]);

  // Reset per-tab transient input errors cleanly when switching tabs
  const handleSwitchTab = (nextTab: AttributeTab) => {
    if (nextTab === activeTab) return;
    setActiveTab(nextTab);
    setNewName('');
    setSubmitAttempted(false);
    setAddError('');
    setSearch('');
  };

  const activeItems = activeTab === 'colors' ? productColors : productModels;

  // Live duplicate & validation check over existing items in active tab
  const liveValidation = useMemo(
    () =>
      validateNewAttributeName({
        rawName: newName,
        tab: activeTab,
        existingItems: activeItems,
      }),
    [newName, activeTab, activeItems]
  );

  const inlineAddWarning = useMemo(() => {
    if (addError) return addError;
    if (!newName.trim() && !submitAttempted) return '';
    if (liveValidation.isDuplicate || (newName.trim() && !liveValidation.valid)) {
      return liveValidation.error || '';
    }
    if (submitAttempted && !liveValidation.valid) {
      return liveValidation.error || '';
    }
    return '';
  }, [addError, newName, submitAttempted, liveValidation]);

  // Strictly in-memory usage computation (ZERO new Firestore reads)
  const usageReport = useMemo(
    () =>
      computeAttributeUsageReport({
        colors: productColors,
        models: productModels,
        products: loadedProducts,
      }),
    [productColors, productModels, loadedProducts]
  );

  const totalUnusedCount = useMemo(() => {
    if (
      !usageReport.hasProductData ||
      usageReport.unusedColorsCount === null ||
      usageReport.unusedModelsCount === null
    ) {
      return null;
    }
    return usageReport.unusedColorsCount + usageReport.unusedModelsCount;
  }, [usageReport]);

  const activeUsageMap =
    activeTab === 'colors' ? usageReport.colorUsageById : usageReport.modelUsageById;

  const displayedItems = useMemo(
    () =>
      filterAndSortAttributes({
        items: activeItems,
        usageById: activeUsageMap,
        hasProductData: usageReport.hasProductData,
        search,
        sort,
        unusedOnly,
      }),
    [activeItems, activeUsageMap, usageReport.hasProductData, search, sort, unusedOnly]
  );

  const effectiveLoading = loading || refreshing;
  const effectiveError = localError || error;
  const isFiltered = Boolean(search.trim() || (usageReport.hasProductData && unusedOnly));

  const triggerGuardedRefresh = async () => {
    const remaining = getAttributesRefreshCooldownSec(
      lastRefreshAt,
      Date.now(),
      ATTRIBUTES_REFRESH_COOLDOWN_MS
    );
    if (remaining > 0) {
      toast.info(`অনুগ্রহ করে ${formatAttributeCount(remaining)} সেকেন্ড পর আবার রিফ্রেশ করুন।`);
      return;
    }
    setLastRefreshAt(Date.now());
    setCooldownSec(Math.ceil(ATTRIBUTES_REFRESH_COOLDOWN_MS / 1000));
    setLocalError(null);
    setRefreshing(true);
    try {
      await onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'তালিকা লোড করা যায়নি।';
      setLocalError(msg);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSubmitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canAdd) return;
    if (addGuardRef.current || adding) return;

    setSubmitAttempted(true);
    setAddError('');

    const check = validateNewAttributeName({
      rawName: newName,
      tab: activeTab,
      existingItems: activeItems,
    });
    if (!check.valid) {
      setAddError(check.error || 'সঠিক নাম লিখুন।');
      return;
    }

    const cleanName = buildAttributeAddInputName(newName);
    addGuardRef.current = true;
    setAdding(true);

    try {
      const created =
        activeTab === 'colors'
          ? await onAddColor(cleanName)
          : await onAddModel(cleanName);

      setNewName('');
      setSubmitAttempted(false);
      setAddError('');

      if (created?.id) {
        setRecentlyAddedId(created.id);
        if (recentTimerRef.current !== null) {
          window.clearTimeout(recentTimerRef.current);
        }
        recentTimerRef.current = window.setTimeout(() => {
          setRecentlyAddedId(null);
        }, 1600);
      }

      toast.success(
        activeTab === 'colors'
          ? `"${cleanName}" রঙ তালিকায় যোগ হয়েছে।`
          : `"${cleanName}" মডেল / সাইজ তালিকায় যোগ হয়েছে।`
      );
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'তালিকায় যোগ করা যায়নি — আবার চেষ্টা করুন।';
      setAddError(msg);
    } finally {
      addGuardRef.current = false;
      setAdding(false);
    }
  };

  const openDeleteModal = (item: AttributeDisplayItem) => {
    if (!permissions.canDelete) return;
    setDeleteTarget({
      tab: activeTab,
      id: item.id,
      name: item.name,
      usageCount: item.usageCount,
    });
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
    if (!deleteTarget || !permissions.canDelete) return;
    if (deleteGuardRef.current || deletingId) return;

    const requiresAck = deleteTarget.usageCount !== null && deleteTarget.usageCount > 0;
    if (requiresAck && !deleteAckChecked) return;

    deleteGuardRef.current = true;
    setDeletingId(deleteTarget.id);
    setDeleteError('');

    const targetSnapshot = deleteTarget;
    try {
      if (targetSnapshot.tab === 'colors') {
        await onDeleteColor(targetSnapshot.id, targetSnapshot.name);
      } else {
        await onDeleteModel(targetSnapshot.id, targetSnapshot.name);
      }

      setDeleteTarget(null);
      setDeleteAckChecked(false);
      toast.success(`"${targetSnapshot.name}" তালিকা থেকে মুছে ফেলা হয়েছে।`);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'মুছে ফেলা যায়নি — আপনার অনুমতি বা নেটওয়ার্ক যাচাই করুন।';
      setDeleteError(msg);
    } finally {
      deleteGuardRef.current = false;
      setDeletingId(null);
    }
  };

  if (!permissions.canView) {
    return (
      <div className="max-w-3xl mx-auto rounded-2xl p-6 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] text-center space-y-2">
        <p className="text-sm font-bold text-[var(--color-text-primary)]">
          এই পেজ দেখার অনুমতি আপনার অ্যাকাউন্টে নেই।
        </p>
        <p className="text-xs text-[var(--color-text-muted)]">
          প্রয়োজনে অ্যাডমিন বা সুপার অ্যাডমিনের সাথে যোগাযোগ করুন।
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto w-full space-y-3.5 overflow-x-hidden">
      {/* HEADER + COMPACT SUMMARY CARD */}
      <div className="glass-surface rounded-2xl p-4 sm:p-5 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#0f172b] border border-[#d4af37]/45 flex items-center justify-center shrink-0 shadow-xs">
              {activeTab === 'colors' ? (
                <Palette className="w-5 h-5 text-[#d4af37]" />
              ) : (
                <Ruler className="w-5 h-5 text-[#d4af37]" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-black tracking-tight text-[var(--color-text-primary)]">
                রঙ ও মডেল / সাইজ
              </h2>
              <p className="text-xs sm:text-sm text-[var(--color-text-muted)]">
                ভ্যারিয়েন্ট তৈরির দ্রুত তালিকা — পণ্যে সরাসরি নাম সংরক্ষিত থাকে
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="md"
            onClick={triggerGuardedRefresh}
            disabled={effectiveLoading || cooldownSec > 0}
            leftIcon={
              <RefreshCw
                className={`w-3.5 h-3.5 ${effectiveLoading ? 'animate-spin' : ''}`}
              />
            }
            className="whitespace-nowrap shrink-0"
            title={
              cooldownSec > 0
                ? `${formatAttributeCount(cooldownSec)} সেকেন্ড পর আবার রিফ্রেশ করা যাবে`
                : 'তালিকা রিফ্রেশ করুন'
            }
          >
            {cooldownSec > 0 ? `Refresh (${formatAttributeCount(cooldownSec)}s)` : 'Refresh'}
          </Button>
        </div>

        {/* 3 COMPACT SUMMARY STATS */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl px-3 py-2 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)]">
            <div className="text-[11px] font-medium text-[var(--color-text-muted)] truncate">
              মোট রঙ
            </div>
            <div className="text-base sm:text-lg font-black font-mono tabular-nums text-[var(--color-text-primary)]">
              {formatAttributeCount(productColors.length)}
            </div>
          </div>

          <div className="rounded-xl px-3 py-2 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)]">
            <div className="text-[11px] font-medium text-[var(--color-text-muted)] truncate">
              মোট মডেল/সাইজ
            </div>
            <div className="text-base sm:text-lg font-black font-mono tabular-nums text-[var(--color-text-primary)]">
              {formatAttributeCount(productModels.length)}
            </div>
          </div>

          <div
            className="rounded-xl px-3 py-2 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)]"
            title={
              usageReport.hasProductData
                ? 'লোড থাকা পণ্যগুলোর মধ্যে অব্যবহৃত অ্যাট্রিবিউটের মোট সংখ্যা'
                : 'পণ্যের তালিকা এখনো লোড হয়নি'
            }
          >
            <div className="text-[11px] font-medium text-[var(--color-text-muted)] truncate">
              অব্যবহৃত
            </div>
            <div className="text-base sm:text-lg font-black font-mono tabular-nums text-[var(--color-text-primary)]">
              {totalUnusedCount !== null ? formatAttributeCount(totalUnusedCount) : '—'}
            </div>
          </div>
        </div>

        {/* SEGMENTED TABS WITH GPU SLIDING INDICATOR */}
        <div
          role="tablist"
          aria-label="Attribute type tabs"
          className="relative grid grid-cols-2 p-1 rounded-xl bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)]"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-lg bg-[#0f172b] border border-[#d4af37]/65 shadow-xs transition-transform duration-200 ease-out motion-reduce:transition-none"
            style={{
              transform: activeTab === 'colors' ? 'translateX(0%)' : 'translateX(100%)',
            }}
          />

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'colors'}
            onClick={() => handleSwitchTab('colors')}
            className={`relative z-10 py-2 px-3 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'colors'
                ? 'text-[#f8fafc]'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            <Palette
              className={`w-3.5 h-3.5 shrink-0 ${
                activeTab === 'colors' ? 'text-[#d4af37]' : 'opacity-75'
              }`}
            />
            <span>রঙ ({formatAttributeCount(productColors.length)})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'models'}
            onClick={() => handleSwitchTab('models')}
            className={`relative z-10 py-2 px-3 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'models'
                ? 'text-[#f8fafc]'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            <Ruler
              className={`w-3.5 h-3.5 shrink-0 ${
                activeTab === 'models' ? 'text-[#d4af37]' : 'opacity-75'
              }`}
            />
            <span>মডেল / সাইজ ({formatAttributeCount(productModels.length)})</span>
          </button>
        </div>

        {/* INLINE ADD ROW */}
        {permissions.canAdd && (
          <form onSubmit={handleSubmitAdd} className="space-y-2" noValidate>
            <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
              <div className="relative flex-1 min-w-0">
                <Input
                  ref={addInputRef}
                  type="text"
                  value={newName}
                  maxLength={MAX_ATTRIBUTE_NAME_LENGTH + 10}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    if (addError) setAddError('');
                  }}
                  placeholder={
                    activeTab === 'colors'
                      ? 'নতুন রঙের নাম লিখুন (যেমন: Space Black)'
                      : 'নতুন মডেল বা সাইজ লিখুন (যেমন: 256GB / XL)'
                  }
                  aria-label={
                    activeTab === 'colors' ? 'নতুন রঙের নাম' : 'নতুন মডেল বা সাইজের নাম'
                  }
                  disabled={adding}
                  className={
                    inlineAddWarning
                      ? 'border-[var(--color-danger-border)] focus:ring-rose-500/20 pr-14'
                      : 'pr-14'
                  }
                />
                {newName.trim().length > 0 && (
                  <span
                    className={`absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-mono tabular-nums pointer-events-none ${
                      newName.trim().length > MAX_ATTRIBUTE_NAME_LENGTH
                        ? 'text-[var(--color-danger-text)] font-bold'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {formatAttributeCount(newName.trim().length)}/{formatAttributeCount(MAX_ATTRIBUTE_NAME_LENGTH)}
                  </span>
                )}
              </div>

              <button
                type="submit"
                disabled={
                  adding ||
                  !newName.trim() ||
                  liveValidation.isDuplicate ||
                  newName.trim().length > MAX_ATTRIBUTE_NAME_LENGTH
                }
                className="sm-btn-press inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-[#0f172b] font-bold text-xs sm:text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0 min-h-[42px]"
              >
                {adding ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                <span>{adding ? 'যোগ হচ্ছে...' : 'যোগ করুন'}</span>
              </button>
            </div>

            {inlineAddWarning && (
              <div
                role="alert"
                className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-danger-text)] px-1"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{inlineAddWarning}</span>
              </div>
            )}
          </form>
        )}
      </div>

      {/* ERROR BANNER */}
      {effectiveError && (
        <div className="rounded-2xl p-4 border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 text-xs sm:text-sm font-semibold text-[var(--color-danger-text)]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="truncate">{effectiveError}</span>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={triggerGuardedRefresh}
            disabled={effectiveLoading || cooldownSec > 0}
            className="whitespace-nowrap shrink-0"
          >
            আবার চেষ্টা করুন
          </Button>
        </div>
      )}

      {/* SEARCH, SORT & UNUSED FILTER TOOLBAR + CHIP GRID */}
      <div className="glass-surface rounded-2xl p-4 sm:p-5 border border-[var(--color-border-subtle)] bg-[var(--color-surface-card)] space-y-3.5">
        <div className="flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
          {/* Search Input */}
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-[var(--color-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                activeTab === 'colors' ? 'রঙ খুঁজুন...' : 'মডেল বা সাইজ খুঁজুন...'
              }
              aria-label="তালিকায় খুঁজুন"
              className="pl-9 pr-8"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
                aria-label="সার্চ মুছুন"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Sort Select */}
            <div className="relative flex items-center">
              <ArrowUpDown className="w-3.5 h-3.5 text-[var(--color-text-muted)] absolute left-2.5 pointer-events-none" />
              <select
                value={!usageReport.hasProductData && sort !== 'name_asc' ? 'name_asc' : sort}
                onChange={(e) => setSort(e.target.value as AttributeSort)}
                aria-label="সাজানোর ধরন"
                className="h-9 pl-8 pr-3 rounded-xl bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-xs font-semibold text-[var(--color-input-text)] focus:outline-hidden focus:ring-2 focus:ring-[var(--color-focus-ring)]/25 cursor-pointer"
              >
                <option value="name_asc">A–Z (নাম)</option>
                {usageReport.hasProductData && (
                  <>
                    <option value="most_used">সবচেয়ে বেশি ব্যবহৃত আগে</option>
                    <option value="unused_first">অব্যবহৃত আগে</option>
                  </>
                )}
              </select>
            </div>

            {/* Unused Only Toggle */}
            {usageReport.hasProductData && (
              <button
                type="button"
                onClick={() => setUnusedOnly((prev) => !prev)}
                aria-pressed={unusedOnly}
                className={`h-9 px-3 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  unusedOnly
                    ? 'bg-[#0f172b] text-[#f8fafc] border-[#d4af37]/70'
                    : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-subtle)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                <Filter className="w-3.5 h-3.5 shrink-0" />
                <span>শুধু অব্যবহৃত</span>
              </button>
            )}
          </div>
        </div>

        {/* Quiet note when no product catalog is loaded in memory yet */}
        {!usageReport.hasProductData && activeItems.length > 0 && (
          <p className="text-[11px] text-[var(--color-text-muted)]">
            পণ্যের ডেটা হাতে না থাকায় ব্যবহারের সংখ্যা দেখানো হচ্ছে না (Products ট্যাব খুললে স্বয়ংক্রিয়ভাবে গণনা দেখাবে)।
          </p>
        )}

        {/* CONTENT: LOADING SKELETON / EMPTY / FILTERED EMPTY / CHIP-CARD GRID */}
        {effectiveLoading && activeItems.length === 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div
                key={idx}
                className="h-16 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)] p-3 animate-pulse motion-reduce:animate-none space-y-2"
              >
                <div className="h-3.5 w-2/3 rounded bg-[var(--color-border-primary)]/40" />
                <div className="h-2.5 w-1/2 rounded bg-[var(--color-border-primary)]/25" />
              </div>
            ))}
          </div>
        ) : activeItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]/50 p-8 text-center space-y-3">
            <div className="w-11 h-11 rounded-2xl bg-[#0f172b]/10 dark:bg-[#0f172b] border border-[#d4af37]/35 mx-auto flex items-center justify-center text-[#d4af37]">
              {activeTab === 'colors' ? (
                <Palette className="w-5 h-5" />
              ) : (
                <Ruler className="w-5 h-5" />
              )}
            </div>
            <div className="space-y-1">
              <p className="text-sm font-bold text-[var(--color-text-primary)]">
                {activeTab === 'colors'
                  ? 'কোনো রঙ নেই — প্রথমটি যোগ করুন'
                  : 'কোনো মডেল বা সাইজ নেই — প্রথমটি যোগ করুন'}
              </p>
              <p className="text-xs text-[var(--color-text-muted)]">
                উপরের ঘরে নাম লিখে Enter চাপলেই সাথে সাথে তালিকায় যুক্ত হবে।
              </p>
            </div>
            {permissions.canAdd && (
              <Button
                type="button"
                size="sm"
                onClick={() => addInputRef.current?.focus()}
                className="whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>প্রথমটি যোগ করুন</span>
              </Button>
            )}
          </div>
        ) : displayedItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]/50 p-7 text-center space-y-2.5">
            <p className="text-sm font-bold text-[var(--color-text-primary)]">
              খুঁজে পাওয়া যায়নি
            </p>
            <p className="text-xs text-[var(--color-text-muted)]">
              বর্তমান সার্চ বা ফিল্টারের সাথে কোনো {activeTab === 'colors' ? 'রঙ' : 'মডেল/সাইজ'} মিলছে না।
            </p>
            {isFiltered && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setUnusedOnly(false);
                }}
              >
                ফিল্টার মুছুন
              </Button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
            {displayedItems.map((item) => {
              const isJustAdded = recentlyAddedId === item.id;
              const swatch =
                activeTab === 'colors' ? resolveColorSwatch(item.name) : null;

              return (
                <div
                  key={item.id}
                  className={`group relative rounded-xl border px-3 py-2.5 transition-all duration-150 motion-reduce:transition-none flex flex-col justify-between gap-1.5 min-w-0 ${
                    isJustAdded
                      ? 'bg-[#0f172b]/5 dark:bg-[#d4af37]/10 border-[#d4af37] ring-2 ring-[#d4af37]/30 animate-in fade-in zoom-in-95 motion-reduce:animate-none'
                      : 'bg-[var(--color-surface-card)] border-[var(--color-border-subtle)] hover:border-[#d4af37]/55'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      {activeTab === 'colors' && swatch && (
                        <span
                          aria-hidden="true"
                          className="w-3 h-3 rounded-full shrink-0 border border-slate-900/20 dark:border-white/25"
                          style={
                            swatch.matched && swatch.hex
                              ? { backgroundColor: swatch.hex }
                              : {
                                  backgroundImage:
                                    'repeating-linear-gradient(135deg, #94a3b8 0 2px, #cbd5e1 2px 4px)',
                                }
                          }
                        />
                      )}
                      <span
                        className="text-xs sm:text-sm font-bold text-[var(--color-text-primary)] truncate"
                        title={item.name}
                      >
                        {item.name}
                      </span>
                    </div>

                    {permissions.canDelete && (
                      <button
                        type="button"
                        onClick={() => openDeleteModal(item)}
                        disabled={deletingId === item.id}
                        aria-label={`"${item.name}" মুছুন`}
                        title="মুছুন"
                        className="p-1.5 -mr-1 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity motion-reduce:transition-none cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {deletingId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  {item.usageCount !== null && (
                    <div className="text-[11px] font-medium tabular-nums truncate">
                      {item.usageCount > 0 ? (
                        <span className="text-[var(--color-text-secondary)]">
                          {formatAttributeCount(item.usageCount)} পণ্যে ব্যবহৃত
                        </span>
                      ) : (
                        <span className="text-[var(--color-text-muted)]">অব্যবহৃত</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* CENTERED DELETE CONFIRMATION MODAL (SafeModalPortal supports Android Back & Esc) */}
      <SafeModalPortal
        isOpen={Boolean(deleteTarget)}
        onClose={closeDeleteModal}
        disableClose={Boolean(deletingId)}
      >
        {deleteTarget && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0f172b]/75 backdrop-blur-xs"
            onClick={closeDeleteModal}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="attr-delete-modal-title"
              className="w-full max-w-md rounded-2xl border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 border-b border-[var(--color-border-subtle)] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] flex items-center justify-center shrink-0">
                    <Trash2 className="w-4 h-4 text-[var(--color-danger-text)]" />
                  </div>
                  <h3
                    id="attr-delete-modal-title"
                    className="text-sm sm:text-base font-black text-[var(--color-text-primary)] truncate"
                  >
                    {deleteTarget.tab === 'colors' ? 'রঙ মুছুন' : 'মডেল / সাইজ মুছুন'}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={closeDeleteModal}
                  disabled={Boolean(deletingId)}
                  className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer disabled:opacity-50"
                  aria-label="বন্ধ করুন"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="rounded-xl px-3.5 py-2.5 bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)]">
                  <div className="text-[11px] font-medium text-[var(--color-text-muted)]">
                    নির্বাচিত {deleteTarget.tab === 'colors' ? 'রঙ' : 'মডেল / সাইজ'}
                  </div>
                  <div className="text-sm font-black text-[var(--color-text-primary)] break-words mt-0.5">
                    {deleteTarget.name}
                  </div>
                </div>

                {deleteTarget.usageCount !== null && deleteTarget.usageCount > 0 ? (
                  <div className="space-y-3">
                    <div className="rounded-xl p-3.5 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs sm:text-sm text-[var(--color-danger-text)] space-y-1.5">
                      <div className="flex items-start gap-2 font-bold">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>
                          এটি {formatAttributeCount(deleteTarget.usageCount)} টি পণ্যে ব্যবহৃত — মুছলে নতুন পণ্য বানানোর সময় তালিকায় পাওয়া যাবে না; তবে আগের পণ্যগুলোর ভ্যারিয়েন্টের নাম অপরিবর্তিত থাকবে।
                        </span>
                      </div>
                    </div>

                    <label className="flex items-center gap-2.5 p-2.5 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]/60 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={deleteAckChecked}
                        onChange={(e) => setDeleteAckChecked(e.target.checked)}
                        disabled={Boolean(deletingId)}
                        className="w-4 h-4 accent-[#d4af37] rounded cursor-pointer shrink-0"
                      />
                      <span className="text-xs sm:text-sm font-bold text-[var(--color-text-primary)]">
                        আমি বুঝেছি
                      </span>
                    </label>
                  </div>
                ) : deleteTarget.usageCount === null ? (
                  <p className="text-xs sm:text-sm text-[var(--color-text-secondary)] leading-relaxed">
                    "{deleteTarget.name}" তালিকা থেকে মুছে ফেলতে চান? মুছলে নতুন পণ্য বানানোর সময় তালিকায় পাওয়া যাবে না; তবে আগের কোনো পণ্যে ব্যবহৃত থাকলে তার নাম অপরিবর্তিত থাকবে।
                  </p>
                ) : (
                  <p className="text-xs sm:text-sm text-[var(--color-text-secondary)] leading-relaxed">
                    "{deleteTarget.name}" কোনো সক্রিয় পণ্যে ব্যবহৃত নয়। তালিকা থেকে মুছে ফেলতে চান?
                  </p>
                )}

                {deleteError && (
                  <div
                    role="alert"
                    className="rounded-xl p-3 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs font-semibold text-[var(--color-danger-text)]"
                  >
                    {deleteError}
                  </div>
                )}
              </div>

              <div className="px-5 py-3.5 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]/40 flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={closeDeleteModal}
                  disabled={Boolean(deletingId)}
                >
                  বাতিল
                </Button>
                <button
                  type="button"
                  onClick={() => void handleConfirmDelete()}
                  disabled={
                    Boolean(deletingId) ||
                    (deleteTarget.usageCount !== null &&
                      deleteTarget.usageCount > 0 &&
                      !deleteAckChecked)
                  }
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs sm:text-sm font-bold transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                >
                  {deletingId ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  <span>{deletingId ? 'মুছছে...' : 'মুছে ফেলুন'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
};

export default AttributesPanel;
