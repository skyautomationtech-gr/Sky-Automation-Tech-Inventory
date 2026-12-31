import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CornerDownRight,
  Download,
  Edit3,
  ExternalLink,
  Filter,
  Folder,
  FolderOpen,
  FolderTree,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Category, Product, UserProfile } from '../types';
import {
  CATEGORIES_REFRESH_COOLDOWN_MS,
  CategoryLevel,
  CategoryTreeNode,
  MAX_CATEGORY_NAME_LENGTH,
  buildCategoryTree,
  buildCategoryWriteArgs,
  filterCategoryTree,
  formatCategoryDisplayName,
  formatCategoryNumber,
  getCategoriesRefreshCooldownSec,
  getCategoryPermissions,
  validateCategoryNameInput,
} from '../utils/categoriesManagement';
import SafeModalPortal from './SafeModalPortal';
import { Button, FormField, Input, useToast } from '../design-system';

export interface CategoriesPanelProps {
  categories: Category[];
  /** Already-loaded in-memory products (ZERO new Firestore reads). */
  loadedProducts: Product[];
  user: UserProfile | null;
  loading?: boolean;
  error?: string | null;
  onRefresh: () => Promise<void>;
  onCreateCategory: (payload: {
    name: string;
    level: CategoryLevel;
    parentId: string | null;
  }) => Promise<Category>;
  onUpdateCategory: (payload: {
    id: string;
    name: string;
    level: CategoryLevel;
    parentId: string | null;
  }) => Promise<void>;
  onDeleteCategory: (id: string, name: string) => Promise<void>;
  onExportCsv: () => Promise<void> | void;
  onViewCategoryProducts?: (categoryName: string) => void;
}

interface FormModalState {
  mode: 'create' | 'edit';
  level: CategoryLevel;
  parentId: string | null;
  parentTrailNames: string[];
  editingCategory?: Category;
}

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const cleanQuery = query.trim();
  if (!cleanQuery) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(cleanQuery.toLowerCase());
  if (idx === -1) return <>{text}</>;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + cleanQuery.length);
  const after = text.slice(idx + cleanQuery.length);
  return (
    <>
      {before}
      <mark className="bg-[#d4af37]/25 text-[var(--color-text-primary)] rounded-xs px-0.5 font-extrabold">
        {match}
      </mark>
      {after}
    </>
  );
}

const LEVEL_LABEL: Record<CategoryLevel, string> = {
  main: 'Main',
  sub: 'Sub',
  child: 'Child',
};

const LEVEL_LABEL_BN: Record<CategoryLevel, string> = {
  main: 'মূল (Main)',
  sub: 'সাব (Sub)',
  child: 'চাইল্ড (Child)',
};

export const CategoriesPanel: React.FC<CategoriesPanelProps> = ({
  categories,
  loadedProducts,
  user,
  loading = false,
  error = null,
  onRefresh,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
  onExportCsv,
  onViewCategoryProducts,
}) => {
  const toast = useToast();
  const permissions = useMemo(() => getCategoryPermissions(user), [user]);

  // Search & filter state (client-side over already-loaded data)
  const [search, setSearch] = useState('');
  const [unusedOnly, setUnusedOnly] = useState(false);

  // Default collapsed Main nodes (empty Set = all closed on initial render)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  // Highlight recently added category
  const [recentlyAddedId, setRecentlyAddedId] = useState<string | null>(null);
  const recentTimerRef = useRef<number | null>(null);

  // Refresh 15s cooldown & export guard
  const [refreshing, setRefreshing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Contextual Create / Edit modal state
  const [formModal, setFormModal] = useState<FormModalState | null>(null);
  const [formName, setFormName] = useState('');
  const [formAttempted, setFormAttempted] = useState(false);
  const [formSubmitError, setFormSubmitError] = useState('');
  const [savingForm, setSavingForm] = useState(false);
  const saveGuardRef = useRef(false);
  const formNameInputRef = useRef<HTMLInputElement | null>(null);

  // Delete confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<CategoryTreeNode | null>(null);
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
        getCategoriesRefreshCooldownSec(lastRefreshAt, Date.now(), CATEGORIES_REFRESH_COOLDOWN_MS)
      );
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [lastRefreshAt]);

  const { roots, summary } = useMemo(
    () => buildCategoryTree(categories, loadedProducts),
    [categories, loadedProducts]
  );

  const filterResult = useMemo(
    () =>
      filterCategoryTree({
        roots,
        search,
        unusedOnly,
        hasProductData: summary.hasProductData,
      }),
    [roots, search, unusedOnly, summary.hasProductData]
  );

  const isFiltering = Boolean(search.trim() || (unusedOnly && summary.hasProductData));

  const effectiveExpandedIds = useMemo(() => {
    if (!isFiltering || filterResult.autoExpandedIds.length === 0) {
      return expandedIds;
    }
    const merged = new Set(expandedIds);
    filterResult.autoExpandedIds.forEach((id) => merged.add(id));
    return merged;
  }, [expandedIds, isFiltering, filterResult.autoExpandedIds]);

  const expandableNodeIds = useMemo(() => {
    const ids: string[] = [];
    for (const mainNode of roots) {
      if (mainNode.children.length > 0) ids.push(mainNode.category.id);
      for (const subNode of mainNode.children) {
        if (subNode.children.length > 0) ids.push(subNode.category.id);
      }
    }
    return ids;
  }, [roots]);

  const allExpanded =
    expandableNodeIds.length > 0 && expandableNodeIds.every((id) => expandedIds.has(id));

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleExpandAll = () => {
    setExpandedIds(new Set(expandableNodeIds));
  };

  const handleCollapseAll = () => {
    setExpandedIds(new Set());
  };

  const liveFormValidation = useMemo(() => {
    if (!formModal) {
      return { valid: false, normalizedName: '', isDuplicate: false };
    }
    return validateCategoryNameInput({
      rawName: formName,
      level: formModal.level,
      parentId: formModal.parentId,
      existingCategories: categories,
      editingId: formModal.mode === 'edit' ? formModal.editingCategory?.id || null : null,
    });
  }, [formModal, formName, categories]);

  const inlineFormError = useMemo(() => {
    if (!formModal) return '';
    if (!formName.trim() && !formAttempted) return '';
    if (liveFormValidation.isDuplicate || (formName.trim() && !liveFormValidation.valid)) {
      return liveFormValidation.error || '';
    }
    if (formAttempted && !liveFormValidation.valid) {
      return liveFormValidation.error || '';
    }
    return '';
  }, [formModal, formName, formAttempted, liveFormValidation]);

  const effectiveLoading = loading || refreshing;
  const effectiveError = localError || error;

  const triggerGuardedRefresh = async () => {
    const remaining = getCategoriesRefreshCooldownSec(
      lastRefreshAt,
      Date.now(),
      CATEGORIES_REFRESH_COOLDOWN_MS
    );
    if (remaining > 0) {
      toast.info(`অনুগ্রহ করে ${formatCategoryNumber(remaining)} সেকেন্ড পর আবার রিফ্রেশ করুন।`);
      return;
    }
    setLastRefreshAt(Date.now());
    setCooldownSec(Math.ceil(CATEGORIES_REFRESH_COOLDOWN_MS / 1000));
    setLocalError(null);
    setRefreshing(true);
    try {
      await onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'ক্যাটেগরি তালিকা লোড করা যায়নি।';
      setLocalError(msg);
    } finally {
      setRefreshing(false);
    }
  };

  const handleExport = async () => {
    if (exportingCsv || categories.length === 0) return;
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

  const openCreateMainModal = () => {
    if (!permissions.canWrite) return;
    setFormModal({
      mode: 'create',
      level: 'main',
      parentId: null,
      parentTrailNames: [],
    });
    setFormName('');
    setFormAttempted(false);
    setFormSubmitError('');
    window.setTimeout(() => formNameInputRef.current?.focus(), 60);
  };

  const openCreateChildModal = (parentNode: CategoryTreeNode, targetLevel: 'sub' | 'child') => {
    if (!permissions.canWrite) return;
    setFormModal({
      mode: 'create',
      level: targetLevel,
      parentId: parentNode.category.id,
      parentTrailNames: parentNode.pathNames,
    });
    setFormName('');
    setFormAttempted(false);
    setFormSubmitError('');
    window.setTimeout(() => formNameInputRef.current?.focus(), 60);
  };

  const openEditModal = (node: CategoryTreeNode) => {
    if (!permissions.canWrite) return;
    const parentTrailNames = node.pathNames.slice(0, -1);
    setFormModal({
      mode: 'edit',
      level: node.normalizedLevel,
      parentId: node.normalizedLevel === 'main' ? null : node.category.parentId || null,
      parentTrailNames,
      editingCategory: node.category,
    });
    setFormName(node.category.name || '');
    setFormAttempted(false);
    setFormSubmitError('');
    window.setTimeout(() => formNameInputRef.current?.focus(), 60);
  };

  const closeFormModal = () => {
    if (savingForm) return;
    setFormModal(null);
    setFormName('');
    setFormAttempted(false);
    setFormSubmitError('');
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formModal || !permissions.canWrite) return;
    if (saveGuardRef.current || savingForm) return;

    setFormAttempted(true);
    setFormSubmitError('');

    const check = validateCategoryNameInput({
      rawName: formName,
      level: formModal.level,
      parentId: formModal.parentId,
      existingCategories: categories,
      editingId: formModal.mode === 'edit' ? formModal.editingCategory?.id || null : null,
    });

    if (!check.valid) {
      setFormSubmitError(check.error || 'ক্যাটেগরির নাম সঠিকভাবে লিখুন।');
      return;
    }

    const args = buildCategoryWriteArgs({
      rawName: formName,
      level: formModal.level,
      parentId: formModal.parentId,
    });

    saveGuardRef.current = true;
    setSavingForm(true);

    try {
      if (formModal.mode === 'edit' && formModal.editingCategory) {
        await onUpdateCategory({
          id: formModal.editingCategory.id,
          name: args.name,
          level: args.level,
          parentId: args.parentId,
        });
        toast.success(`"${args.name}" ক্যাটেগরি আপডেট হয়েছে।`);
        setFormModal(null);
      } else {
        const created = await onCreateCategory({
          name: args.name,
          level: args.level,
          parentId: args.parentId,
        });

        // Auto-expand ancestor path so newly created child/sub is immediately visible
        if (args.parentId) {
          setExpandedIds((prev) => {
            const next = new Set(prev);
            next.add(args.parentId!);
            const parentCat = categories.find((c) => c.id === args.parentId);
            if (parentCat?.parentId) {
              next.add(parentCat.parentId);
            }
            return next;
          });
        }

        if (created?.id) {
          setRecentlyAddedId(created.id);
          if (recentTimerRef.current !== null) {
            window.clearTimeout(recentTimerRef.current);
          }
          recentTimerRef.current = window.setTimeout(() => {
            setRecentlyAddedId(null);
          }, 2000);
        }

        toast.success(`"${args.name}" (${LEVEL_LABEL[args.level]}) ক্যাটেগরি তৈরি হয়েছে।`);
        setFormModal(null);
      }
      setFormName('');
      setFormAttempted(false);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'ক্যাটেগরি সংরক্ষণ করা যায়নি।';
      setFormSubmitError(msg);
    } finally {
      setSavingForm(false);
      saveGuardRef.current = false;
    }
  };

  const openDeleteModal = (node: CategoryTreeNode) => {
    if (!permissions.canWrite) return;
    setDeleteTarget(node);
    setDeleteAckChecked(false);
    setDeleteError('');
  };

  const closeDeleteModal = () => {
    if (deletingId) return;
    setDeleteTarget(null);
    setDeleteAckChecked(false);
    setDeleteError('');
  };

  const deleteBlocksByDirectProduct = Boolean(
    deleteTarget && deleteTarget.metrics.directProductCount > 0
  );
  const deleteRequiresAck = Boolean(
    deleteTarget &&
      !deleteBlocksByDirectProduct &&
      (deleteTarget.metrics.descendantIds.length > 0 ||
        deleteTarget.metrics.descendantActiveProductCount > 0)
  );

  const handleConfirmDelete = async () => {
    if (!deleteTarget || !permissions.canWrite) return;
    if (deleteBlocksByDirectProduct) return;
    if (deleteRequiresAck && !deleteAckChecked) return;
    if (deleteGuardRef.current || deletingId) return;

    deleteGuardRef.current = true;
    setDeletingId(deleteTarget.category.id);
    setDeleteError('');

    const targetSnapshot = deleteTarget;
    try {
      await onDeleteCategory(targetSnapshot.category.id, targetSnapshot.category.name);
      toast.success(`"${targetSnapshot.category.name}" ক্যাটেগরি মুছে ফেলা হয়েছে।`);
      setDeleteTarget(null);
      setDeleteAckChecked(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'ক্যাটেগরি মুছে ফেলা যায়নি।';
      setDeleteError(msg);
    } finally {
      setDeletingId(null);
      deleteGuardRef.current = false;
    }
  };

  const resetFilters = () => {
    setSearch('');
    setUnusedOnly(false);
  };

  if (!permissions.canView) {
    return (
      <div className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-8 text-center space-y-2">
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
    <div className="space-y-4">
      {/* 1. Header & Unboxed Summary Strip */}
      <div className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#0f172b] border border-[#d4af37]/45 flex items-center justify-center shrink-0 shadow-xs">
              <FolderTree size={18} className="text-[#d4af37]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-extrabold text-[var(--color-text-primary)] tracking-tight">
                  Categories
                </h2>
                <span className="text-xs font-semibold tabular-nums text-[var(--color-text-muted)]">
                  · মোট {formatCategoryNumber(summary.totalCategories)}টি
                </span>
              </div>
              <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                পণ্যের ৩-স্তরের ক্যাটেগরি কাঠামো (Main → Sub → Child) পরিচালনা ও ব্যবহার দেখুন।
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
              aria-label="ক্যাটেগরি তালিকা রিফ্রেশ করুন"
              title={
                cooldownSec > 0
                  ? `${formatCategoryNumber(cooldownSec)} সেকেন্ড পর আবার রিফ্রেশ করা যাবে`
                  : 'ক্যাটেগরি তালিকা রিফ্রেশ করুন'
              }
            >
              {cooldownSec > 0
                ? `রিফ্রেশ (${formatCategoryNumber(cooldownSec)}s)`
                : 'রিফ্রেশ'}
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={handleExport}
              isLoading={exportingCsv}
              disabled={exportingCsv || categories.length === 0}
              leftIcon={<Download size={15} />}
              className="!h-[38px] !px-3.5 whitespace-nowrap shrink-0"
              title="সকল ক্যাটেগরি ও স্টক মেট্রিক CSV ফাইলে রপ্তানি করুন"
            >
              CSV Export
            </Button>

            {permissions.canWrite && (
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={openCreateMainModal}
                leftIcon={<Plus size={15} />}
                className="!h-[38px] !px-4 whitespace-nowrap shrink-0"
              >
                নতুন মূল ক্যাটেগরি
              </Button>
            )}
          </div>
        </div>

        {/* Summary Metrics Strip (Unboxed Stat Cells) */}
        <div className="mt-4 pt-4 border-t border-[var(--color-border-subtle)] grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-6">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
              মূল (Main)
            </p>
            <p className="text-lg sm:text-xl font-extrabold tabular-nums text-[var(--color-text-primary)] mt-0.5">
              {formatCategoryNumber(summary.mainCount)}
            </p>
          </div>

          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
              সাব (Sub)
            </p>
            <p className="text-lg sm:text-xl font-extrabold tabular-nums text-[var(--color-text-primary)] mt-0.5">
              {formatCategoryNumber(summary.subCount)}
            </p>
          </div>

          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
              চাইল্ড (Child)
            </p>
            <p className="text-lg sm:text-xl font-extrabold tabular-nums text-[var(--color-text-primary)] mt-0.5">
              {formatCategoryNumber(summary.childCount)}
            </p>
          </div>

          <button
            type="button"
            disabled={!summary.hasProductData}
            onClick={() => {
              if (!summary.hasProductData) return;
              setUnusedOnly((prev) => !prev);
            }}
            className="text-left group cursor-pointer disabled:cursor-default focus:outline-hidden"
            title={
              summary.hasProductData
                ? '০ পণ্য ও সন্তানহীন অব্যবহৃত ক্যাটেগরি ফিল্টার করুন'
                : 'পণ্যের ডেটা লোড না থাকায় অব্যবহৃত হিসাব এখনো পাওয়া যায়নি'
            }
          >
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] group-hover:text-[var(--color-text-primary)] transition-colors">
              অব্যবহৃত
            </p>
            <p
              className={`text-lg sm:text-xl font-extrabold tabular-nums mt-0.5 ${
                unusedOnly
                  ? 'text-[var(--color-warning-text)] underline underline-offset-4'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              {summary.unusedCount === null
                ? '—'
                : formatCategoryNumber(summary.unusedCount)}
            </p>
          </button>
        </div>

        {!permissions.canWrite && (
          <p className="mt-3 pt-2.5 border-t border-[var(--color-border-subtle)] text-xs text-[var(--color-text-muted)]">
            আপনার অ্যাকাউন্ট থেকে ক্যাটেগরি তালিকা দেখা ও CSV এক্সপোর্ট করা যাবে; নতুন ক্যাটেগরি তৈরি, এডিট বা মুছে ফেলা শুধু Admin / Super Admin করতে পারবেন।
          </p>
        )}
      </div>

      {/* 2. Search, Unused Toggle & Expand/Collapse Toolbar */}
      <div className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1">
            <Search
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="যেকোনো স্তরের ক্যাটেগরি নাম খুঁজুন..."
              aria-label="যেকোনো স্তরের ক্যাটেগরি নাম খুঁজুন"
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

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!summary.hasProductData}
              onClick={() => setUnusedOnly((prev) => !prev)}
              aria-pressed={unusedOnly}
              title={
                summary.hasProductData
                  ? '০ পণ্য ও সন্তান নেই এমন ক্যাটেগরি দেখান'
                  : 'পণ্যের তালিকা লোড হলে অব্যবহৃত ফিল্টার চালু হবে'
              }
              className={`inline-flex items-center gap-1.5 h-[36px] px-3 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                !summary.hasProductData
                  ? 'opacity-55 cursor-not-allowed bg-[var(--color-surface-card)] text-[var(--color-text-muted)] border-[var(--color-border-subtle)]'
                  : unusedOnly
                  ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)] cursor-pointer'
                  : 'bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer'
              }`}
            >
              <Filter size={13} />
              <span>
                শুধু অব্যবহৃত
                {summary.unusedCount !== null
                  ? ` (${formatCategoryNumber(summary.unusedCount)})`
                  : ''}
              </span>
            </button>

            {expandableNodeIds.length > 0 && (
              <button
                type="button"
                onClick={allExpanded ? handleCollapseAll : handleExpandAll}
                className="inline-flex items-center gap-1.5 h-[36px] px-3 rounded-xl text-xs font-semibold border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {allExpanded ? (
                  <>
                    <ChevronsDownUp size={13} />
                    <span>সব বন্ধ করুন</span>
                  </>
                ) : (
                  <>
                    <ChevronsUpDown size={13} />
                    <span>সব খুলুন</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-muted)]">
          <div className="flex items-center gap-2">
            <span className="tabular-nums">
              {isFiltering
                ? `${formatCategoryNumber(roots.length)}টি মূল শাখার মধ্যে ${formatCategoryNumber(
                    filterResult.visibleCount
                  )}টি দেখাচ্ছে`
                : `মোট ${formatCategoryNumber(roots.length)}টি মূল শাখা — ক্লিক করে বিস্তারিত দেখুন`}
            </span>
            {isFiltering && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
              >
                ফিল্টার মুছুন
              </button>
            )}
          </div>

          {!summary.hasProductData && categories.length > 0 && (
            <span>হাতে থাকা পণ্য-ডেটা লোড থাকলে পণ্যের সংখ্যা দেখাবে</span>
          )}
        </div>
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
            leftIcon={<RefreshCw size={13} />}
            className="whitespace-nowrap shrink-0"
          >
            আবার চেষ্টা
          </Button>
        </div>
      )}

      {/* 3. Tree Area (Single Column, Normal Page Scroll, Zero Nested Scrollbars) */}
      {effectiveLoading && categories.length === 0 ? (
        <div className="space-y-2.5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] p-4 flex items-center justify-between gap-3 animate-pulse motion-reduce:animate-none"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-7 h-7 rounded-lg bg-[var(--color-surface-muted)] shrink-0" />
                <div className="space-y-1.5 flex-1">
                  <div className="h-4 w-44 rounded bg-[var(--color-surface-muted)]" />
                  <div className="h-3 w-32 rounded bg-[var(--color-surface-muted)]" />
                </div>
              </div>
              <div className="h-8 w-24 rounded-lg bg-[var(--color-surface-muted)] shrink-0" />
            </div>
          ))}
        </div>
      ) : filterResult.nodes.length === 0 ? (
        <div className="sm-glass-card rounded-2xl border border-[var(--color-border-primary)] px-6 py-12 text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl mx-auto bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] flex items-center justify-center">
            <FolderTree size={20} />
          </div>
          {categories.length === 0 ? (
            <>
              <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
                কোনো ক্যাটেগরি নেই — প্রথম মূল ক্যাটেগরি যোগ করুন
              </h3>
              <p className="text-xs text-[var(--color-text-muted)] max-w-md mx-auto">
                {permissions.canWrite
                  ? 'ক্যাটালগে পণ্য শ্রেণিবিন্যাস শুরু করতে "নতুন মূল ক্যাটেগরি" বাটনে ক্লিক করুন।'
                  : 'এখনো কোনো ক্যাটেগরি নিবন্ধিত হয়নি।'}
              </p>
              {permissions.canWrite && (
                <div className="pt-1">
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    onClick={openCreateMainModal}
                    leftIcon={<Plus size={15} />}
                    className="!h-[38px] whitespace-nowrap"
                  >
                    নতুন মূল ক্যাটেগরি
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <h3 className="text-sm font-bold text-[var(--color-text-primary)]">
                খোঁজা বা ফিল্টারের সাথে কোনো ক্যাটেগরি মেলেনি
              </h3>
              <p className="text-xs text-[var(--color-text-muted)]">
                অন্য নাম লিখে দেখুন অথবা অব্যবহৃত ফিল্টারটি সরিয়ে দিন।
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
        <div className="space-y-2.5">
          {filterResult.nodes.map((mainNode) => {
            const mainCat = mainNode.category;
            const mainExpanded = effectiveExpandedIds.has(mainCat.id);
            const hasSubChildren = mainNode.children.length > 0;
            const isRecentMain = recentlyAddedId === mainCat.id;
            const mainDisplayName = formatCategoryDisplayName(mainCat.name);

            return (
              <section
                key={mainCat.id}
                className={`sm-glass-card rounded-2xl border transition-colors ${
                  isRecentMain
                    ? 'border-[#d4af37] ring-2 ring-[#d4af37]/30'
                    : 'border-[var(--color-border-primary)] hover:border-amber-500/35'
                }`}
              >
                {/* Main Category Row */}
                <div className="p-3.5 sm:px-4 sm:py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => toggleExpand(mainCat.id)}
                      aria-expanded={mainExpanded}
                      aria-label={
                        mainExpanded
                          ? `${mainDisplayName} বন্ধ করুন`
                          : `${mainDisplayName} খুলুন`
                      }
                      className="w-7 h-7 mt-0.5 rounded-lg flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] transition-colors cursor-pointer shrink-0"
                    >
                      <ChevronRight
                        size={16}
                        className={`transition-transform duration-150 motion-reduce:transition-none ${
                          mainExpanded ? 'rotate-90 text-[#d4af37]' : ''
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => toggleExpand(mainCat.id)}
                      className="flex items-start gap-2.5 min-w-0 flex-1 text-left cursor-pointer focus:outline-hidden"
                    >
                      <span className="w-7 h-7 mt-0.5 rounded-lg bg-[#0f172b] text-[#d4af37] border border-[#d4af37]/30 flex items-center justify-center shrink-0">
                        {mainExpanded ? <FolderOpen size={14} /> : <Folder size={14} />}
                      </span>

                      <div className="min-w-0 flex-1">
                        <h3
                          className="text-[14px] sm:text-[15px] font-bold tracking-normal text-[var(--color-text-primary)] leading-snug break-words line-clamp-2"
                          title={mainCat.name}
                        >
                          <HighlightMatch text={mainDisplayName} query={search} />
                        </h3>

                        <p className="text-xs text-[var(--color-text-muted)] mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                          <span className="font-semibold text-[var(--color-text-secondary)]">
                            {LEVEL_LABEL[mainNode.normalizedLevel]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatCategoryNumber(mainNode.metrics.directChildCount)} সাব</span>
                          {mainNode.metrics.totalChildCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {formatCategoryNumber(mainNode.metrics.totalChildCount)} চাইল্ড
                              </span>
                            </>
                          )}
                          {summary.hasProductData && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span
                                className={
                                  mainNode.metrics.rollupProductCount > 0
                                    ? 'font-semibold text-[var(--color-text-primary)]'
                                    : ''
                                }
                              >
                                {formatCategoryNumber(mainNode.metrics.rollupProductCount)} পণ্য
                              </span>
                            </>
                          )}
                          {mainNode.metrics.isUnused && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-500 dark:text-slate-400 font-medium">
                                অব্যবহৃত
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </button>
                  </div>

                  {/* Main Row Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 pl-9 sm:pl-0 shrink-0">
                    {summary.hasProductData &&
                      mainNode.metrics.rollupProductCount > 0 &&
                      onViewCategoryProducts &&
                      mainNode.normalizedLevel === 'main' && (
                        <button
                          type="button"
                          onClick={() => onViewCategoryProducts(mainCat.name)}
                          className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors whitespace-nowrap"
                          title="ক্যাটালগে এই ক্যাটেগরির পণ্য দেখুন"
                        >
                          <ExternalLink size={13} />
                          <span>পণ্য দেখুন</span>
                        </button>
                      )}

                    {permissions.canWrite && mainNode.normalizedLevel === 'main' && (
                      <button
                        type="button"
                        onClick={() => openCreateChildModal(mainNode, 'sub')}
                        className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 text-[var(--color-text-primary)] hover:bg-[#d4af37]/20 cursor-pointer transition-colors whitespace-nowrap"
                        title={`${mainDisplayName}-এর অধীনে নতুন Sub যোগ করুন`}
                      >
                        <Plus size={13} className="text-[#d4af37]" />
                        <span>Sub</span>
                      </button>
                    )}

                    {permissions.canWrite && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditModal(mainNode)}
                          className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                          aria-label={`${mainCat.name} সম্পাদনা করুন`}
                          title="নাম সম্পাদনা করুন"
                        >
                          <Edit3 size={13} />
                        </button>

                        <button
                          type="button"
                          disabled={deletingId === mainCat.id}
                          onClick={() => openDeleteModal(mainNode)}
                          className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:brightness-95 cursor-pointer disabled:opacity-50 transition-colors"
                          aria-label={`${mainCat.name} মুছুন`}
                          title="ক্যাটেগরি মুছুন"
                        >
                          {deletingId === mainCat.id ? (
                            <Loader2
                              size={13}
                              className="animate-spin motion-reduce:animate-none"
                            />
                          ) : (
                            <Trash2 size={13} />
                          )}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Expanded Sub Tree Branch */}
                {mainExpanded && (
                  <div className="px-3.5 sm:px-4 pb-3.5 pt-1 border-t border-[var(--color-border-subtle)]/70">
                    {!hasSubChildren ? (
                      <div className="ml-4 sm:ml-6 pl-4 border-l border-[var(--color-border-primary)] py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-muted)]">
                        <span>এই মূল ক্যাটেগরিতে এখনো কোনো সাব-ক্যাটেগরি নেই।</span>
                        {permissions.canWrite && mainNode.normalizedLevel === 'main' && (
                          <button
                            type="button"
                            onClick={() => openCreateChildModal(mainNode, 'sub')}
                            className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-[#d4af37] hover:underline cursor-pointer"
                          >
                            <Plus size={12} />
                            <span>প্রথম Sub যোগ করুন</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="ml-3.5 sm:ml-5 pl-4 sm:pl-5 border-l border-[var(--color-border-primary)] space-y-2 pt-2">
                        {mainNode.children.map((subNode) => {
                          const subCat = subNode.category;
                          const subExpanded = effectiveExpandedIds.has(subCat.id);
                          const isRecentSub = recentlyAddedId === subCat.id;
                          const subDisplayName = formatCategoryDisplayName(subCat.name);

                          return (
                            <div
                              key={subCat.id}
                              className={`relative rounded-xl border transition-colors ${
                                isRecentSub
                                  ? 'border-[#d4af37] bg-[#d4af37]/8 ring-2 ring-[#d4af37]/25'
                                  : 'border-[var(--color-border-subtle)] bg-[var(--color-surface-muted)]/55'
                              }`}
                            >
                              {/* Horizontal tree branch connector tick */}
                              <span
                                aria-hidden="true"
                                className="absolute -left-4 sm:-left-5 top-5 w-4 sm:w-5 h-px bg-[var(--color-border-primary)]"
                              />

                              <div className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                <div className="flex items-start gap-2 min-w-0 flex-1">
                                  <button
                                    type="button"
                                    onClick={() => toggleExpand(subCat.id)}
                                    aria-expanded={subExpanded}
                                    aria-label={
                                      subExpanded
                                        ? `${subDisplayName} চাইল্ড বন্ধ করুন`
                                        : `${subDisplayName} চাইল্ড খুলুন`
                                    }
                                    className="w-6 h-6 mt-0.5 rounded-md flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card)] transition-colors cursor-pointer shrink-0"
                                  >
                                    <ChevronRight
                                      size={14}
                                      className={`transition-transform duration-150 motion-reduce:transition-none ${
                                        subExpanded ? 'rotate-90 text-[#d4af37]' : ''
                                      }`}
                                    />
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => toggleExpand(subCat.id)}
                                    className="min-w-0 flex-1 text-left cursor-pointer focus:outline-hidden"
                                  >
                                    <p
                                      className="text-[13.5px] font-semibold text-[var(--color-text-primary)] leading-snug break-words line-clamp-2"
                                      title={subCat.name}
                                    >
                                      <HighlightMatch text={subDisplayName} query={search} />
                                    </p>

                                    <p className="text-[11.5px] text-[var(--color-text-muted)] mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                                      <span className="font-semibold text-[var(--color-text-secondary)]">
                                        Sub
                                      </span>
                                      <span aria-hidden="true">·</span>
                                      <span>
                                        {formatCategoryNumber(subNode.metrics.directChildCount)} চাইল্ড
                                      </span>
                                      {summary.hasProductData && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span
                                            className={
                                              subNode.metrics.rollupProductCount > 0
                                                ? 'font-semibold text-[var(--color-text-primary)]'
                                                : ''
                                            }
                                          >
                                            {formatCategoryNumber(subNode.metrics.rollupProductCount)} পণ্য
                                          </span>
                                        </>
                                      )}
                                      {subNode.metrics.isUnused && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="text-slate-500 dark:text-slate-400 font-medium">
                                            অব্যবহৃত
                                          </span>
                                        </>
                                      )}
                                    </p>
                                  </button>
                                </div>

                                {permissions.canWrite && (
                                  <div className="flex flex-wrap items-center gap-1.5 pl-8 sm:pl-0 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => openCreateChildModal(subNode, 'child')}
                                      className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer transition-colors whitespace-nowrap"
                                      title={`${subDisplayName}-এর অধীনে নতুন Child যোগ করুন`}
                                    >
                                      <Plus size={12} className="text-[#d4af37]" />
                                      <span>Child</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => openEditModal(subNode)}
                                      className="inline-flex items-center justify-center w-7.5 h-7.5 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                                      aria-label={`${subCat.name} সম্পাদনা করুন`}
                                      title="নাম সম্পাদনা করুন"
                                    >
                                      <Edit3 size={12} />
                                    </button>

                                    <button
                                      type="button"
                                      disabled={deletingId === subCat.id}
                                      onClick={() => openDeleteModal(subNode)}
                                      className="inline-flex items-center justify-center w-7.5 h-7.5 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:brightness-95 cursor-pointer disabled:opacity-50 transition-colors"
                                      aria-label={`${subCat.name} মুছুন`}
                                      title="সাব-ক্যাটেগরি মুছুন"
                                    >
                                      {deletingId === subCat.id ? (
                                        <Loader2
                                          size={12}
                                          className="animate-spin motion-reduce:animate-none"
                                        />
                                      ) : (
                                        <Trash2 size={12} />
                                      )}
                                    </button>
                                  </div>
                                )}
                              </div>

                              {/* Expanded Child Tree Nodes */}
                              {subExpanded && (
                                <div className="px-3 pb-2.5 pt-0.5">
                                  {subNode.children.length === 0 ? (
                                    <div className="ml-3 pl-3.5 border-l border-[var(--color-border-primary)] py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-muted)]">
                                      <span>কোনো চাইল্ড-ক্যাটেগরি নেই।</span>
                                      {permissions.canWrite && (
                                        <button
                                          type="button"
                                          onClick={() => openCreateChildModal(subNode, 'child')}
                                          className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-[#d4af37] hover:underline cursor-pointer"
                                        >
                                          <Plus size={11} />
                                          <span>প্রথম Child যোগ করুন</span>
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="ml-3 pl-3.5 border-l border-[var(--color-border-primary)] space-y-1.5 pt-1">
                                      {subNode.children.map((childNode) => {
                                        const childCat = childNode.category;
                                        const isRecentChild = recentlyAddedId === childCat.id;
                                        const childDisplayName = formatCategoryDisplayName(
                                          childCat.name
                                        );

                                        return (
                                          <div
                                            key={childCat.id}
                                            className={`relative rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 transition-colors ${
                                              isRecentChild
                                                ? 'border-[#d4af37] bg-[#d4af37]/10 ring-2 ring-[#d4af37]/25'
                                                : 'border-[var(--color-border-subtle)] bg-[var(--color-surface-card)]'
                                            }`}
                                          >
                                            <span
                                              aria-hidden="true"
                                              className="absolute -left-3.5 top-4.5 w-3.5 h-px bg-[var(--color-border-primary)]"
                                            />

                                            <div className="flex items-start gap-2 min-w-0 flex-1">
                                              <CornerDownRight
                                                size={13}
                                                className="text-[var(--color-text-muted)] mt-0.5 shrink-0"
                                              />
                                              <div className="min-w-0 flex-1">
                                                <p
                                                  className="text-[13px] font-medium text-[var(--color-text-primary)] leading-snug break-words line-clamp-2"
                                                  title={childCat.name}
                                                >
                                                  <HighlightMatch
                                                    text={childDisplayName}
                                                    query={search}
                                                  />
                                                </p>

                                                <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                                                  <span>Child</span>
                                                  {summary.hasProductData && (
                                                    <>
                                                      <span aria-hidden="true">·</span>
                                                      <span
                                                        className={
                                                          childNode.metrics.rollupProductCount > 0
                                                            ? 'font-semibold text-[var(--color-text-primary)]'
                                                            : ''
                                                        }
                                                      >
                                                        {formatCategoryNumber(
                                                          childNode.metrics.rollupProductCount
                                                        )}{' '}
                                                        পণ্য
                                                      </span>
                                                    </>
                                                  )}
                                                  {childNode.metrics.isUnused && (
                                                    <>
                                                      <span aria-hidden="true">·</span>
                                                      <span className="text-slate-500 dark:text-slate-400 font-medium">
                                                        অব্যবহৃত
                                                      </span>
                                                    </>
                                                  )}
                                                </p>
                                              </div>
                                            </div>

                                            {permissions.canWrite && (
                                              <div className="flex items-center gap-1 shrink-0">
                                                <button
                                                  type="button"
                                                  onClick={() => openEditModal(childNode)}
                                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-muted)] cursor-pointer transition-colors"
                                                  aria-label={`${childCat.name} সম্পাদনা করুন`}
                                                  title="নাম সম্পাদনা করুন"
                                                >
                                                  <Edit3 size={11} />
                                                </button>

                                                <button
                                                  type="button"
                                                  disabled={deletingId === childCat.id}
                                                  onClick={() => openDeleteModal(childNode)}
                                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:brightness-95 cursor-pointer disabled:opacity-50 transition-colors"
                                                  aria-label={`${childCat.name} মুছুন`}
                                                  title="চাইল্ড-ক্যাটেগরি মুছুন"
                                                >
                                                  {deletingId === childCat.id ? (
                                                    <Loader2
                                                      size={11}
                                                      className="animate-spin motion-reduce:animate-none"
                                                    />
                                                  ) : (
                                                    <Trash2 size={11} />
                                                  )}
                                                </button>
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Centered Create / Edit Category Modal (SafeModalPortal + Glass Card) */}
      <SafeModalPortal
        isOpen={Boolean(formModal)}
        onClose={closeFormModal}
        disableClose={savingForm}
        fallbackTitle="ক্যাটেগরি ফর্ম দেখানো যায়নি"
      >
        {formModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 animate-fadeIn"
            role="dialog"
            aria-modal="true"
            aria-labelledby="category-form-modal-title"
          >
            <div
              className="fixed inset-0 bg-[#070b16]/68 backdrop-blur-xs transition-opacity"
              onClick={closeFormModal}
            />

            <div
              onClick={(e) => e.stopPropagation()}
              className="sm-modal-enter relative z-10 w-full max-w-lg max-h-[88vh] bg-[var(--color-surface-card)] backdrop-blur-xl border border-[var(--color-border-primary)] rounded-2xl shadow-[var(--shadow-dropdown)] overflow-hidden flex flex-col"
            >
              {/* Header */}
              <div className="px-5 py-4 border-b border-[var(--color-border-subtle)] flex items-start justify-between gap-3 shrink-0 bg-[var(--glass-bg)]">
                <div className="min-w-0">
                  <h3
                    id="category-form-modal-title"
                    className="text-base font-extrabold text-[var(--color-text-primary)] font-display"
                  >
                    {formModal.mode === 'edit'
                      ? 'ক্যাটেগরির নাম সম্পাদনা করুন'
                      : formModal.level === 'main'
                      ? 'নতুন মূল ক্যাটেগরি'
                      : formModal.level === 'sub'
                      ? 'নতুন Sub ক্যাটেগরি যোগ করুন'
                      : 'নতুন Child ক্যাটেগরি যোগ করুন'}
                  </h3>
                  <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                    স্তর: {LEVEL_LABEL_BN[formModal.level]}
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

              {/* Scrollable Body */}
              <form id="category-modal-form" onSubmit={handleSubmitForm} className="flex flex-col flex-1 min-h-0">
                <div className="p-5 overflow-y-auto flex-1 space-y-4">
                  {/* Clear Parent Context Chip */}
                  {formModal.level !== 'main' && formModal.parentTrailNames.length > 0 && (
                    <div className="rounded-xl border border-[#d4af37]/35 bg-[#d4af37]/10 px-3.5 py-2.5 text-xs text-[var(--color-text-primary)]">
                      <span className="font-bold">
                        {formModal.parentTrailNames.join(' → ')}
                      </span>
                      <span className="text-[var(--color-text-secondary)]">
                        {formModal.mode === 'edit'
                          ? `-এর অধীনে ${LEVEL_LABEL[formModal.level]}`
                          : `-এর অধীনে ${LEVEL_LABEL[formModal.level]} যোগ হচ্ছে`}
                      </span>
                    </div>
                  )}

                  {formModal.mode === 'edit' && (
                    <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--color-warning-text)] flex items-start gap-2">
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <span>
                        নাম বদলালে শুধু ক্যাটেগরি তালিকার নাম আপডেট হবে; আগে থাকা পণ্যের সংরক্ষিত ক্যাটেগরি নাম স্বয়ংক্রিয়ভাবে বদলাবে না।
                      </span>
                    </div>
                  )}

                  <FormField
                    label="ক্যাটেগরির নাম"
                    required
                    error={inlineFormError || undefined}
                  >
                    <Input
                      ref={formNameInputRef}
                      type="text"
                      value={formName}
                      onChange={(e) => {
                        setFormName(e.target.value);
                        if (formSubmitError) setFormSubmitError('');
                      }}
                      placeholder={
                        formModal.level === 'main'
                          ? 'যেমন: Watches'
                          : formModal.level === 'sub'
                          ? 'যেমন: Smart Watches'
                          : 'যেমন: AMOLED Calling'
                      }
                      maxLength={MAX_CATEGORY_NAME_LENGTH}
                      error={Boolean(inlineFormError)}
                      disabled={savingForm}
                    />
                  </FormField>

                  <div className="flex items-center justify-between text-[11px] text-[var(--color-text-muted)] tabular-nums">
                    <span>একই প্যারেন্টের অধীনে ডুপ্লিকেট নাম অনুমোদিত নয়</span>
                    <span>
                      {formatCategoryNumber(formName.trim().length)} /{' '}
                      {formatCategoryNumber(MAX_CATEGORY_NAME_LENGTH)}
                    </span>
                  </div>

                  {formSubmitError && formSubmitError !== inlineFormError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--color-danger-text)] flex items-start gap-2"
                    >
                      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                      <span>{formSubmitError}</span>
                    </div>
                  )}
                </div>

                {/* Sticky Footer */}
                <div className="px-5 py-3.5 border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-secondary)]/65 flex items-center justify-end gap-2.5 shrink-0">
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    onClick={closeFormModal}
                    disabled={savingForm}
                    className="!h-[38px] !px-4 whitespace-nowrap"
                  >
                    বাতিল
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    isLoading={savingForm}
                    disabled={!liveFormValidation.valid || savingForm}
                    className="!h-[38px] !px-4 whitespace-nowrap"
                  >
                    {formModal.mode === 'edit' ? 'আপডেট করুন' : 'সংরক্ষণ করুন'}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        )}
      </SafeModalPortal>

      {/* Centered Delete Confirmation Modal */}
      <SafeModalPortal
        isOpen={Boolean(deleteTarget)}
        onClose={closeDeleteModal}
        disableClose={Boolean(deletingId)}
        fallbackTitle="মুছে ফেলার নিশ্চিতকরণ দেখানো যায়নি"
      >
        {deleteTarget && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 animate-fadeIn"
            role="dialog"
            aria-modal="true"
            aria-labelledby="category-delete-modal-title"
          >
            <div
              className="fixed inset-0 bg-[#070b16]/68 backdrop-blur-xs transition-opacity"
              onClick={closeDeleteModal}
            />

            <div
              onClick={(e) => e.stopPropagation()}
              className="sm-modal-enter relative z-10 w-full max-w-lg max-h-[88vh] bg-[var(--color-surface-card)] backdrop-blur-xl border border-[var(--color-border-primary)] rounded-2xl shadow-[var(--shadow-dropdown)] overflow-hidden flex flex-col"
            >
              {/* Header */}
              <div className="px-5 py-4 border-b border-[var(--color-border-subtle)] flex items-start justify-between gap-3 shrink-0 bg-[var(--glass-bg)]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] flex items-center justify-center shrink-0">
                    <AlertTriangle size={17} />
                  </div>
                  <div className="min-w-0">
                    <h3
                      id="category-delete-modal-title"
                      className="text-base font-extrabold text-[var(--color-text-primary)] font-display"
                    >
                      ক্যাটেগরি মুছে ফেলুন?
                    </h3>
                    <p className="text-xs text-[var(--color-text-muted)] truncate">
                      {LEVEL_LABEL_BN[deleteTarget.normalizedLevel]}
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

              {/* Body */}
              <div className="p-5 overflow-y-auto flex-1 space-y-3.5 text-xs text-[var(--color-text-secondary)]">
                <div className="rounded-xl border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] p-3.5 space-y-1">
                  <p className="text-sm font-bold text-[var(--color-text-primary)] break-words">
                    {deleteTarget.category.name}
                  </p>
                  <p className="text-xs text-[var(--color-text-muted)] break-words">
                    পথ: {deleteTarget.pathNames.join(' → ')}
                  </p>
                </div>

                {/* Recursive Descendant Warning */}
                {deleteTarget.metrics.descendantIds.length > 0 && (
                  <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3.5 space-y-1.5 text-[var(--color-danger-text)]">
                    <p className="font-bold">
                      সতর্কতা: এর নিচের{' '}
                      {formatCategoryNumber(deleteTarget.metrics.descendantIds.length)}টি
                      সন্তান ক্যাটেগরিও একসাথে স্থায়ীভাবে মুছে যাবে।
                    </p>
                    <p className="opacity-90 break-words">
                      উদাহরণ: {deleteTarget.metrics.descendantNames.slice(0, 5).join(', ')}
                      {deleteTarget.metrics.descendantNames.length > 5
                        ? ` (+আরও ${formatCategoryNumber(
                            deleteTarget.metrics.descendantNames.length - 5
                          )}টি)`
                        : ''}
                    </p>
                  </div>
                )}

                {/* Direct Active Product Block (Preserving Existing Guard) */}
                {deleteBlocksByDirectProduct ? (
                  <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3.5 space-y-2 text-[var(--color-danger-text)]">
                    <p className="font-bold">
                      এই ক্যাটেগরিটি বর্তমানে{' '}
                      {formatCategoryNumber(deleteTarget.metrics.directProductCount)}টি সক্রিয়
                      পণ্যে ব্যবহৃত হচ্ছে — তাই এখন মোছা যাবে না।
                    </p>
                    <p className="opacity-90">
                      আগে ওই পণ্যগুলোর ক্যাটেগরি বদলে তারপর আবার চেষ্টা করুন।
                    </p>
                  </div>
                ) : (
                  <>
                    {deleteTarget.metrics.descendantActiveProductCount > 0 && (
                      <div className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3.5 space-y-1 text-[var(--color-danger-text)]">
                        <p className="font-bold">
                          এই শাখার সন্তান ক্যাটেগরিগুলোর সাথে{' '}
                          {formatCategoryNumber(
                            deleteTarget.metrics.descendantActiveProductCount
                          )}
                          টি সক্রিয় পণ্য যুক্ত আছে।
                        </p>
                        <p className="opacity-90">
                          মুছে ফেললে পণ্যগুলো মুছবে না—তাদের ডকুমেন্টে আগের ক্যাটেগরির নাম লেখা হিসেবে থেকে যাবে, তবে নতুন ড্রপডাউন ও ক্যাটেগরি তালিকায় আর দেখা যাবে না।
                        </p>
                      </div>
                    )}

                    <p className="text-[var(--color-text-muted)] leading-relaxed">
                      মুছে ফেললে শুধু ক্যাটেগরি তালিকা থেকে ডকুমেন্ট সরবে; কোনো পণ্য ডকুমেন্ট মুছবে না (আগের পণ্যে লেখা নাম অপরিবর্তিত থাকবে)।
                    </p>
                  </>
                )}

                {deleteRequiresAck && (
                  <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={deleteAckChecked}
                      onChange={(e) => setDeleteAckChecked(e.target.checked)}
                      className="mt-0.5 rounded border-[var(--color-border-primary)] text-rose-600 focus:ring-rose-500 cursor-pointer"
                    />
                    <span className="font-semibold text-[var(--color-text-primary)]">
                      আমি বুঝেছি — ক্যাটেগরি ও এর নিচের সব সন্তান স্থায়ীভাবে মুছে যাবে।
                    </span>
                  </label>
                )}

                {deleteError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 font-semibold text-[var(--color-danger-text)]"
                  >
                    {deleteError}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="px-5 py-3.5 border-t border-[var(--color-border-subtle)] bg-[var(--color-bg-secondary)]/65 flex items-center justify-end gap-2.5 shrink-0">
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  onClick={closeDeleteModal}
                  disabled={Boolean(deletingId)}
                  className="!h-[38px] !px-4 whitespace-nowrap"
                >
                  বাতিল
                </Button>
                {deleteBlocksByDirectProduct &&
                deleteTarget.normalizedLevel === 'main' &&
                onViewCategoryProducts ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    onClick={() => {
                      const catName = deleteTarget.category.name;
                      closeDeleteModal();
                      onViewCategoryProducts(catName);
                    }}
                    leftIcon={<ExternalLink size={14} />}
                    className="!h-[38px] !px-4 whitespace-nowrap"
                  >
                    পণ্য দেখুন
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="danger"
                    size="md"
                    isLoading={Boolean(deletingId)}
                    disabled={
                      deleteBlocksByDirectProduct ||
                      (deleteRequiresAck && !deleteAckChecked) ||
                      Boolean(deletingId)
                    }
                    onClick={handleConfirmDelete}
                    leftIcon={<Trash2 size={14} />}
                    className="!h-[38px] !px-4 whitespace-nowrap"
                  >
                    স্থায়ীভাবে মুছুন
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
};

export default CategoriesPanel;
