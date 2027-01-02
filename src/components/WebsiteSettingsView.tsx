import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Eye,
  Globe,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Truck,
  Activity,
} from 'lucide-react';
import ProductImage from './ProductImage';
import SafeModalPortal from './SafeModalPortal';
import { WebsiteSettingsPaymentTab } from './WebsiteSettingsPaymentTab';
import { Button, useToast } from '../design-system';
import {
  getWebStoreSettings,
  getWebStoreVisibility,
  saveWebStoreSettings,
  saveWebStoreVisibility,
} from '../firebase/webConfigDb';
import { getProducts } from '../firebase/db';
import { dbCache, localStore } from '../firebase/sessionProfile';
import {
  type PublicCatalogExcludedProduct,
  type PublicCatalogMetaSummary,
  buildPublicCatalogDocs,
  getPublicCatalogMeta,
  inspectPublicCatalogExclusions,
  rebuildPublicCatalog,
} from '../utils/publicCatalog';
import {
  WEB_NOTICE_MAX_LEN,
  analyzePublicCatalogIssues,
  canEnableWebStore,
  getEligibleWebProducts,
  getWebStoreDefaultContact,
  normalizeBdPhoneInput,
  sanitizeDeliveryConfig,
  validateWebStoreSettings,
} from '../utils/webStoreValidation';
import {
  DEFAULT_WEB_STORE_SETTINGS,
  type PublicCatalogStockState,
  type WebStoreSettings,
} from '../types/webStore';
import type { CompanySettings, Product, SubBrand, UserProfile } from '../types';

export interface WebsiteSettingsViewProps {
  user: UserProfile;
  companySettings?: CompanySettings | null;
  subBrands?: SubBrand[];
  products?: Product[];
}

type WebsiteTabId = 'general' | 'payment' | 'delivery' | 'visibility' | 'status';
type VisibilityFilter = 'all' | 'visible' | 'hidden' | 'no_image' | 'no_desc';

const TABS: Array<{ id: WebsiteTabId; label: string; icon: React.ComponentType<{ size?: number; className?: string }> }> = [
  { id: 'general', label: 'সাধারণ', icon: Settings2 },
  { id: 'payment', label: 'পেমেন্ট', icon: CreditCard },
  { id: 'delivery', label: 'ডেলিভারি', icon: Truck },
  { id: 'visibility', label: 'দৃশ্যমানতা', icon: Eye },
  { id: 'status', label: 'ক্যাটালগ-অবস্থা', icon: Activity },
];

const STOCK_STATE_LABELS: Record<PublicCatalogStockState, { label: string; cls: string }> = {
  in: { label: 'ইন স্টক', cls: 'text-[var(--color-success-text)]' },
  low: { label: 'লো স্টক', cls: 'text-[var(--color-warning-text)]' },
  out: { label: 'স্টক শেষ', cls: 'text-[var(--color-danger-text)]' },
};

const ISSUE_LABELS: Record<'missing_image' | 'zero_price' | 'no_variants', string> = {
  missing_image: 'ছবি নেই',
  zero_price: 'দাম ০',
  no_variants: 'ভ্যারিয়েন্ট নেই',
};

const REBUILD_COOLDOWN_SEC = 15;

function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500 disabled:opacity-50 ${
        checked ? 'bg-[#d4af37]' : 'bg-[var(--color-border-primary)]'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

function formatDateTimeBn(ts: number): string {
  if (!ts) return 'কখনো হালনাগাদ হয়নি';
  try {
    return new Date(ts).toLocaleString('bn-BD', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(ts).toLocaleString();
  }
}

export const WebsiteSettingsView: React.FC<WebsiteSettingsViewProps> = ({
  user,
  companySettings,
  subBrands = [],
  products: propProducts = [],
}) => {
  const { showToast } = useToast();
  const isPrivileged =
    user?.role === 'admin' || user?.role === 'superadmin' || (user?.role as string) === 'super_admin';

  const [activeTab, setActiveTab] = useState<WebsiteTabId>('general');
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingVisibility, setSavingVisibility] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [draft, setDraft] = useState<WebStoreSettings>({
    ...DEFAULT_WEB_STORE_SETTINGS,
    cod: { ...DEFAULT_WEB_STORE_SETTINGS.cod },
    methods: [],
    banglaQr: { ...DEFAULT_WEB_STORE_SETTINGS.banglaQr },
    delivery: { ...DEFAULT_WEB_STORE_SETTINGS.delivery },
    contact: { ...DEFAULT_WEB_STORE_SETTINGS.contact },
  });

  // Delivery text inputs for smooth typing before roundMoney2
  const [insideDhakaInput, setInsideDhakaInput] = useState('70');
  const [outsideDhakaInput, setOutsideDhakaInput] = useState('120');
  const [freeAboveInput, setFreeAboveInput] = useState('');

  // Visibility state
  const [savedHiddenIds, setSavedHiddenIds] = useState<string[]>([]);
  const [draftHiddenIds, setDraftHiddenIds] = useState<string[]>([]);
  const [visSearch, setVisSearch] = useState('');
  const [visFilter, setVisFilter] = useState<VisibilityFilter>('all');
  const [bulkConfirmMode, setBulkConfirmMode] = useState<'show_all' | 'hide_all' | null>(null);

  // Catalog meta & fresh product snapshot state
  const [catalogMeta, setCatalogMeta] = useState<PublicCatalogMetaSummary | null>(null);
  const [freshProducts, setFreshProducts] = useState<Product[] | null>(null);
  const [lastRebuildExcluded, setLastRebuildExcluded] = useState<PublicCatalogExcludedProduct[] | null>(null);

  const savingSettingsRef = useRef(false);
  const savingVisRef = useRef(false);

  // Prefer fresh manual snapshot or live in-memory cache before falling back to startup props / localStorage
  const cachedProducts = useMemo<Product[]>(() => {
    if (Array.isArray(freshProducts)) return freshProducts;
    if (Array.isArray(dbCache.products) && dbCache.products.length > 0) return dbCache.products;
    if (Array.isArray(propProducts) && propProducts.length > 0) return propProducts;
    const local = localStore.get<Product[]>('products_active');
    return Array.isArray(local) ? local : [];
  }, [freshProducts, propProducts]);

  const loadAll = useCallback(
    async (forceRefreshMeta = false) => {
      if (!isPrivileged) return;
      setLoading(true);
      setErrorBanner(null);
      try {
        const [loadedSettings, loadedVis, loadedMeta] = await Promise.all([
          getWebStoreSettings(),
          getWebStoreVisibility({ forceRefresh: forceRefreshMeta }),
          getPublicCatalogMeta('GZ'),
        ]);

        const defaults = getWebStoreDefaultContact(companySettings, subBrands);
        const mergedContact = {
          whatsapp: loadedSettings.contact.whatsapp || defaults.whatsapp,
          phone: loadedSettings.contact.phone || defaults.phone,
        };

        const hydrated: WebStoreSettings = {
          ...loadedSettings,
          contact: mergedContact,
        };
        setDraft(hydrated);
        setInsideDhakaInput(String(hydrated.delivery.insideDhaka));
        setOutsideDhakaInput(String(hydrated.delivery.outsideDhaka));
        setFreeAboveInput(
          hydrated.delivery.freeAbove === null ? '' : String(hydrated.delivery.freeAbove)
        );
        setSavedHiddenIds(loadedVis.hiddenProductIds);
        setDraftHiddenIds(loadedVis.hiddenProductIds);
        setCatalogMeta(loadedMeta);
      } catch (err: any) {
        const msg = err?.message || 'ওয়েবসাইট সেটিংস লোড করা যায়নি।';
        setErrorBanner(msg);
        showToast(msg, 'error');
      } finally {
        setLoading(false);
      }
    },
    [companySettings, isPrivileged, showToast, subBrands]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const timer = window.setTimeout(() => setCooldownLeft((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownLeft]);

  const eligibleProducts = useMemo(
    () => getEligibleWebProducts(cachedProducts, 'GZ'),
    [cachedProducts]
  );

  const draftHiddenSet = useMemo(() => new Set(draftHiddenIds), [draftHiddenIds]);

  const visibilityDirty = useMemo(() => {
    if (savedHiddenIds.length !== draftHiddenIds.length) return true;
    const s = new Set(savedHiddenIds);
    return draftHiddenIds.some((id) => !s.has(id));
  }, [savedHiddenIds, draftHiddenIds]);

  const filteredProducts = useMemo(() => {
    const q = visSearch.trim().toLowerCase();
    return eligibleProducts.filter((item) => {
      if (q && !item.name.toLowerCase().includes(q) && !item.id.toLowerCase().includes(q)) {
        return false;
      }
      const isHidden = draftHiddenSet.has(item.id);
      if (visFilter === 'visible' && isHidden) return false;
      if (visFilter === 'hidden' && !isHidden) return false;
      if (visFilter === 'no_image' && item.hasImage) return false;
      if (visFilter === 'no_desc' && item.hasDescription) return false;
      return true;
    });
  }, [draftHiddenSet, eligibleProducts, visFilter, visSearch]);

  const previewBundle = useMemo(() => {
    try {
      return buildPublicCatalogDocs(cachedProducts, {
        subBrand: 'GZ',
        hiddenProductIds: savedHiddenIds,
        updatedAt: catalogMeta?.updatedAt || Date.now(),
      });
    } catch {
      return null;
    }
  }, [cachedProducts, catalogMeta?.updatedAt, savedHiddenIds]);

  const catalogIssues = useMemo(
    () => analyzePublicCatalogIssues(cachedProducts, savedHiddenIds, 'GZ'),
    [cachedProducts, savedHiddenIds]
  );

  const excludedProducts = useMemo<PublicCatalogExcludedProduct[]>(() => {
    if (lastRebuildExcluded) return lastRebuildExcluded;
    if (previewBundle) return previewBundle.excludedProducts;
    return inspectPublicCatalogExclusions(cachedProducts, {
      subBrand: 'GZ',
      hiddenProductIds: savedHiddenIds,
    });
  }, [cachedProducts, lastRebuildExcluded, previewBundle, savedHiddenIds]);

  const handleSaveSettings = async (overrideSettings?: WebStoreSettings) => {
    if (savingSettingsRef.current) return;
    setErrorBanner(null);

    const base = overrideSettings ?? draft;
    const candidate: WebStoreSettings = {
      ...base,
      contact: {
        whatsapp: base.contact.whatsapp ? normalizeBdPhoneInput(base.contact.whatsapp) : '',
        phone: base.contact.phone ? normalizeBdPhoneInput(base.contact.phone) : '',
      },
      delivery: sanitizeDeliveryConfig({
        insideDhaka: insideDhakaInput,
        outsideDhaka: outsideDhakaInput,
        freeAbove: freeAboveInput,
      }),
      notice: base.notice.trim(),
    };

    const errors = validateWebStoreSettings(candidate);
    if (errors.length > 0) {
      setErrorBanner(errors[0]);
      showToast(errors[0], 'error');
      return;
    }

    savingSettingsRef.current = true;
    setSavingSettings(true);
    try {
      const saved = await saveWebStoreSettings(candidate);
      setDraft(saved);
      setInsideDhakaInput(String(saved.delivery.insideDhaka));
      setOutsideDhakaInput(String(saved.delivery.outsideDhaka));
      setFreeAboveInput(saved.delivery.freeAbove === null ? '' : String(saved.delivery.freeAbove));
      showToast('ওয়েবসাইট সেটিংস সংরক্ষণ হয়েছে।', 'success');
    } catch (err: any) {
      const msg = err?.message || 'সেটিংস সংরক্ষণ করা যায়নি।';
      setErrorBanner(msg);
      showToast(msg, 'error');
    } finally {
      savingSettingsRef.current = false;
      setSavingSettings(false);
    }
  };

  const handleToggleSiteEnabled = (nextEnabled: boolean) => {
    if (nextEnabled) {
      const candidate: WebStoreSettings = {
        ...draft,
        enabled: true,
        delivery: sanitizeDeliveryConfig({
          insideDhaka: insideDhakaInput,
          outsideDhaka: outsideDhakaInput,
          freeAbove: freeAboveInput,
        }),
      };
      const gate = canEnableWebStore(candidate);
      if (!gate.allowed) {
        setErrorBanner(gate.reasons[0]);
        showToast(gate.reasons[0], 'error');
        return;
      }
    }
    setErrorBanner(null);
    setDraft((prev) => ({ ...prev, enabled: nextEnabled }));
  };

  const handleToggleProductVisibility = (productId: string, showOnSite: boolean) => {
    setDraftHiddenIds((prev) => {
      const next = new Set(prev);
      if (showOnSite) {
        next.delete(productId);
      } else {
        next.add(productId);
      }
      return Array.from(next);
    });
  };

  const handleConfirmBulkVisibility = () => {
    if (!bulkConfirmMode) return;
    if (bulkConfirmMode === 'show_all') {
      setDraftHiddenIds([]);
    } else {
      setDraftHiddenIds(eligibleProducts.map((p) => p.id));
    }
    setBulkConfirmMode(null);
  };

  const handleSaveVisibility = async () => {
    if (savingVisRef.current) return;
    savingVisRef.current = true;
    setSavingVisibility(true);
    setErrorBanner(null);
    try {
      const saved = await saveWebStoreVisibility({ hiddenProductIds: draftHiddenIds });
      setSavedHiddenIds(saved.hiddenProductIds);
      setDraftHiddenIds(saved.hiddenProductIds);

      const res = await rebuildPublicCatalog('GZ', {
        products: cachedProducts,
        hiddenProductIds: saved.hiddenProductIds,
      });
      if (res.excludedProducts) {
        setLastRebuildExcluded(res.excludedProducts);
      }
      if (res.written) {
        setCatalogMeta({
          exists: true,
          subBrand: 'GZ',
          updatedAt: Date.now(),
          hash: res.hash,
          productCount: res.productCount,
          chunkCount: res.chunkCount,
          docBytes: previewBundle?.docs[0]?.bytes ?? 0,
        });
      }
      showToast('পণ্যের দৃশ্যমানতা সংরক্ষিত ও ক্যাটালগ হালনাগাদ হয়েছে।', 'success');
    } catch (err: any) {
      const msg = err?.message || 'দৃশ্যমানতা সংরক্ষণ করা যায়নি।';
      setErrorBanner(msg);
      showToast(msg, 'error');
    } finally {
      savingVisRef.current = false;
      setSavingVisibility(false);
    }
  };

  const handleManualRebuild = async () => {
    if (rebuilding || cooldownLeft > 0) return;
    setRebuilding(true);
    setErrorBanner(null);
    try {
      // Manual rebuild bypasses stale local/memory product cache with a single fresh Firestore read batch
      const latestProducts = await getProducts(false, true);
      setFreshProducts(latestProducts);

      const res = await rebuildPublicCatalog('GZ', {
        products: latestProducts,
        hiddenProductIds: savedHiddenIds,
        forceReadMeta: true,
      });
      if (res.excludedProducts) {
        setLastRebuildExcluded(res.excludedProducts);
      }
      setCooldownLeft(REBUILD_COOLDOWN_SEC);

      if (res.reason === 'unchanged') {
        showToast('আগে থেকেই হালনাগাদ', 'info');
      } else if (res.written) {
        const refreshed = await getPublicCatalogMeta('GZ');
        setCatalogMeta(refreshed);
        showToast('পাবলিক ক্যাটালগ সফলভাবে হালনাগাদ হয়েছে।', 'success');
      } else if (res.reason === 'no_cache') {
        showToast('পণ্য-ক্যাশ খালি; আগে Products পেজ খুলে নিন।', 'error');
      } else {
        showToast(res.error || 'ক্যাটালগ হালনাগাদ করা যায়নি।', 'error');
      }
    } catch (err: any) {
      const msg = err?.message || 'ক্যাটালগ হালনাগাদ করা যায়নি।';
      setErrorBanner(msg);
      showToast(msg, 'error');
    } finally {
      setRebuilding(false);
    }
  };

  if (!isPrivileged) {
    return (
      <div className="fin-canvas-mesh w-full min-h-full p-6 flex items-center justify-center">
        <div className="sm-glass-card max-w-md w-full rounded-2xl p-6 text-center space-y-2">
          <AlertTriangle size={24} className="mx-auto text-[var(--color-warning-text)]" />
          <h2 className="text-[16px] font-bold text-[var(--color-text-primary)]">
            প্রবেশাধিকার নেই
          </h2>
          <p className="text-[13px] text-[var(--color-text-muted)]">
            Website Settings শুধু Admin এবং Super Admin ব্যবহার করতে পারবেন।
          </p>
        </div>
      </div>
    );
  }

  const visibleCount = eligibleProducts.filter((p) => !draftHiddenSet.has(p.id)).length;
  const hiddenCount = eligibleProducts.length - visibleCount;

  return (
    <div className="fin-canvas-mesh sm-page-enter w-full min-h-full">
      <div className="max-w-[980px] mx-auto p-3 sm:p-5 md:p-6 space-y-4">
        {/* Header Card */}
        <header className="sm-glass-card rounded-2xl px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl fin-badge-gold flex items-center justify-center shadow-xs shrink-0">
              <Globe size={17} />
            </div>
            <div className="min-w-0">
              <h1 className="text-[16px] sm:text-[18px] font-bold tracking-tight text-[var(--color-text-primary)] truncate">
                Website Settings
              </h1>
              <p className="text-[12px] text-[var(--color-text-muted)] truncate">
                GadgetZu স্টোরফ্রন্ট · {draft.enabled ? 'চালু' : 'বন্ধ'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadAll(true)}
            disabled={loading}
            aria-label="পুনরায় লোড করুন"
            title="পুনরায় লোড করুন"
            className="sm-btn-press w-10 h-10 rounded-full border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] inline-flex items-center justify-center text-[var(--color-text-secondary)] hover:text-[var(--fin-gold-text)] disabled:opacity-50 cursor-pointer shrink-0"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin fin-text-gold' : ''} />
          </button>
        </header>

        {/* Tab Bar */}
        <nav
          aria-label="Website Settings ট্যাব"
          className="sm-glass-card rounded-2xl p-1.5 overflow-x-auto no-scrollbar"
        >
          <div className="fin-tab-group inline-flex items-center gap-1 min-w-max">
            {TABS.map((t) => {
              const Icon = t.icon;
              const isActive = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => {
                    setActiveTab(t.id);
                    setErrorBanner(null);
                  }}
                  className={`sm-btn-press inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12.5px] font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive ? 'fin-tab-btn-active' : 'fin-tab-btn'
                  }`}
                >
                  <Icon size={14} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {errorBanner && (
          <div className="rounded-2xl px-4 py-2.5 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[13px] font-medium text-[var(--color-danger-text)] flex items-center gap-2">
            <AlertTriangle size={15} className="shrink-0" />
            <span>{errorBanner}</span>
          </div>
        )}

        {loading ? (
          <div className="sm-glass-card rounded-2xl p-6 space-y-3">
            <div className="h-5 w-40 rounded-md sm-skeleton" />
            <div className="h-10 w-full rounded-xl sm-skeleton" />
            <div className="h-10 w-2/3 rounded-xl sm-skeleton" />
          </div>
        ) : (
          <div className="space-y-4">
            {/* TAB 1: সাধারণ */}
            {activeTab === 'general' && (
              <div className="space-y-4">
                <section className="sm-glass-card rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-4">
                  <div className="space-y-0.5 min-w-0">
                    <h2 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                      ওয়েবসাইট চালু
                    </h2>
                    <p className="text-[12.5px] text-[var(--color-text-muted)]">
                      চালু করতে কমপক্ষে একটি পেমেন্ট পদ্ধতি সক্রিয় ও বৈধ ডেলিভারি চার্জ সেট থাকতে হবে।
                    </p>
                  </div>
                  <ToggleSwitch
                    checked={draft.enabled}
                    onChange={handleToggleSiteEnabled}
                    label="ওয়েবসাইট চালু বা বন্ধ"
                  />
                </section>

                <section className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                  <h2 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                    যোগাযোগ ও নোটিশ
                  </h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label
                        htmlFor="web-whatsapp"
                        className="text-[12px] font-semibold text-[var(--color-text-primary)]"
                      >
                        WhatsApp নম্বর
                      </label>
                      <input
                        id="web-whatsapp"
                        type="tel"
                        value={draft.contact.whatsapp}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            contact: { ...draft.contact, whatsapp: e.target.value },
                          })
                        }
                        placeholder="017XXXXXXXX"
                        className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] font-mono text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="web-phone"
                        className="text-[12px] font-semibold text-[var(--color-text-primary)]"
                      >
                        ফোন নম্বর
                      </label>
                      <input
                        id="web-phone"
                        type="tel"
                        value={draft.contact.phone}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            contact: { ...draft.contact, phone: e.target.value },
                          })
                        }
                        placeholder="017XXXXXXXX"
                        className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] font-mono text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[12px]">
                      <label
                        htmlFor="web-notice"
                        className="font-semibold text-[var(--color-text-primary)]"
                      >
                        সাইটের ওপরে দেখানোর নোটিশ (ঐচ্ছিক)
                      </label>
                      <span className="font-mono tabular-nums text-[var(--color-text-muted)]">
                        {draft.notice.length}/{WEB_NOTICE_MAX_LEN}
                      </span>
                    </div>
                    <textarea
                      id="web-notice"
                      rows={2}
                      maxLength={WEB_NOTICE_MAX_LEN}
                      value={draft.notice}
                      onChange={(e) => setDraft({ ...draft, notice: e.target.value })}
                      placeholder="যেমন: ঢাকার ভেতরে ২৪ ঘণ্টায় ডেলিভারি!"
                      className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 resize-none"
                    />
                  </div>
                </section>

                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleSaveSettings()}
                    isLoading={savingSettings}
                    disabled={savingSettings}
                    leftIcon={<Save size={14} />}
                    className="sm-btn-press"
                  >
                    সাধারণ সেটিংস সংরক্ষণ করুন
                  </Button>
                </div>
              </div>
            )}

            {/* TAB 2: পেমেন্ট */}
            {activeTab === 'payment' && (
              <WebsiteSettingsPaymentTab
                draft={draft}
                onChange={setDraft}
                onSave={() => handleSaveSettings()}
                saving={savingSettings}
              />
            )}

            {/* TAB 3: ডেলিভারি */}
            {activeTab === 'delivery' && (
              <div className="space-y-4">
                <section className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
                  <div>
                    <h2 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                      ডেলিভারি চার্জ
                    </h2>
                    <p className="text-[12.5px] text-[var(--color-text-muted)] mt-0.5">
                      প্রতিটি চার্জ ০ থেকে ৫,০০০ টাকার মধ্যে হতে হবে।
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="space-y-1">
                      <label
                        htmlFor="del-inside"
                        className="text-[12px] font-semibold text-[var(--color-text-primary)]"
                      >
                        ঢাকার ভেতরে (৳)
                      </label>
                      <input
                        id="del-inside"
                        type="number"
                        min={0}
                        max={5000}
                        step="0.01"
                        value={insideDhakaInput}
                        onChange={(e) => setInsideDhakaInput(e.target.value)}
                        className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] font-mono tabular-nums text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="del-outside"
                        className="text-[12px] font-semibold text-[var(--color-text-primary)]"
                      >
                        ঢাকার বাইরে (৳)
                      </label>
                      <input
                        id="del-outside"
                        type="number"
                        min={0}
                        max={5000}
                        step="0.01"
                        value={outsideDhakaInput}
                        onChange={(e) => setOutsideDhakaInput(e.target.value)}
                        className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] font-mono tabular-nums text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="del-free"
                        className="text-[12px] font-semibold text-[var(--color-text-primary)]"
                      >
                        এর বেশি অর্ডারে ফ্রি (ঐচ্ছিক ৳)
                      </label>
                      <input
                        id="del-free"
                        type="number"
                        min={0}
                        step="0.01"
                        value={freeAboveInput}
                        onChange={(e) => setFreeAboveInput(e.target.value)}
                        placeholder="খালি = নেই"
                        className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] font-mono tabular-nums text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>
                  </div>
                </section>

                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleSaveSettings()}
                    isLoading={savingSettings}
                    disabled={savingSettings}
                    leftIcon={<Save size={14} />}
                    className="sm-btn-press"
                  >
                    ডেলিভারি সেটিংস সংরক্ষণ করুন
                  </Button>
                </div>
              </div>
            )}

            {/* TAB 4: পণ্যের দৃশ্যমানতা */}
            {activeTab === 'visibility' && (
              <div className="space-y-4">
                <section className="sm-glass-card rounded-2xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                    <div className="text-[var(--color-text-secondary)] tabular-nums">
                      মোট GZ পণ্য: <strong className="text-[var(--color-text-primary)]">{eligibleProducts.length}</strong>
                      {' · '}দৃশ্যমান: <strong className="text-[var(--color-success-text)]">{visibleCount}</strong>
                      {' · '}লুকানো: <strong className="text-[var(--color-text-muted)]">{hiddenCount}</strong>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={eligibleProducts.length === 0}
                        onClick={() => setBulkConfirmMode('show_all')}
                      >
                        সব দেখাও
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={eligibleProducts.length === 0}
                        onClick={() => setBulkConfirmMode('hide_all')}
                      >
                        সব লুকাও
                      </Button>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <Search
                        size={14}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]"
                      />
                      <input
                        type="text"
                        value={visSearch}
                        onChange={(e) => setVisSearch(e.target.value)}
                        placeholder="পণ্যের নাম খুঁজুন..."
                        className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] pl-8 pr-3 py-1.5 text-[13px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>
                    <select
                      aria-label="দৃশ্যমানতা ফিল্টার"
                      value={visFilter}
                      onChange={(e) => setVisFilter(e.target.value as VisibilityFilter)}
                      className="rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--color-input-text)] cursor-pointer focus:outline-hidden focus:border-gold-500"
                    >
                      <option value="all">সব</option>
                      <option value="visible">দৃশ্যমান</option>
                      <option value="hidden">লুকানো</option>
                      <option value="no_image">ছবি নেই</option>
                      <option value="no_desc">বিবরণ নেই</option>
                    </select>
                  </div>
                </section>

                <section className="sm-glass-card rounded-2xl px-4 py-1">
                  {filteredProducts.length === 0 ? (
                    <div className="py-10 text-center text-[13px] text-[var(--color-text-muted)]">
                      {eligibleProducts.length === 0
                        ? 'ক্যাশে কোনো যোগ্য GZ পণ্য পাওয়া যায়নি। আগে Products পেজ খুলে পণ্য লোড করুন।'
                        : 'এই ফিল্টারে কোনো পণ্য পাওয়া যায়নি।'}
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--color-border-subtle)]">
                      {filteredProducts.map((item) => {
                        const isVisible = !draftHiddenSet.has(item.id);
                        const stockInfo = STOCK_STATE_LABELS[item.stockState];
                        const needsAttention = !item.hasImage || !item.hasDescription;
                        return (
                          <div
                            key={item.id}
                            className="py-3 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <ProductImage
                                product={item.product}
                                alt={item.name}
                                preset="thumb"
                                wrapperClassName="w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-[var(--color-border-primary)] bg-[var(--color-input-bg)]"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-[13.5px] font-semibold text-[var(--color-text-primary)] truncate">
                                  {item.name}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--color-text-muted)]">
                                  <span className="font-mono tabular-nums">
                                    ৳{item.priceFrom}
                                    {item.priceTo !== item.priceFrom ? `–৳${item.priceTo}` : ''}
                                  </span>
                                  <span>·</span>
                                  <span className={stockInfo.cls}>{stockInfo.label}</span>
                                  {needsAttention && (
                                    <>
                                      <span>·</span>
                                      <span className="text-[var(--color-warning-text)] font-medium inline-flex items-center gap-1">
                                        <AlertTriangle size={11} />
                                        সাইটে ভালো দেখাবে না ({!item.hasImage ? 'ছবি নেই' : 'বিবরণ নেই'})
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span className="hidden sm:inline text-[11.5px] text-[var(--color-text-muted)]">
                                {isVisible ? 'দৃশ্যমান' : 'লুকানো'}
                              </span>
                              <ToggleSwitch
                                checked={isVisible}
                                onChange={(next) => handleToggleProductVisibility(item.id, next)}
                                label={`${item.name} সাইটে দেখাও`}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12px] text-[var(--color-text-muted)]">
                    {visibilityDirty ? 'অসংরক্ষিত পরিবর্তন রয়েছে।' : 'সব পরিবর্তন সংরক্ষিত।'}
                  </span>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleSaveVisibility()}
                    isLoading={savingVisibility}
                    disabled={savingVisibility || !visibilityDirty}
                    leftIcon={<Save size={14} />}
                    className="sm-btn-press"
                  >
                    দৃশ্যমানতা সংরক্ষণ ও ক্যাটালগ হালনাগাদ
                  </Button>
                </div>
              </div>
            )}

            {/* TAB 5: ক্যাটালগ-অবস্থা */}
            {activeTab === 'status' && (
              <div className="space-y-4">
                <section className="sm-glass-card rounded-2xl p-4 sm:p-5">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="space-y-0.5">
                      <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                        সর্বশেষ হালনাগাদ
                      </div>
                      <div className="text-[13px] font-bold text-[var(--color-text-primary)]">
                        {formatDateTimeBn(catalogMeta?.updatedAt || 0)}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                        পণ্য-সংখ্যা
                      </div>
                      <div className="text-[18px] font-bold font-mono tabular-nums text-[var(--color-text-primary)]">
                        {catalogMeta?.productCount ?? 0}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)] tabular-nums">
                        দৃশ্যমান {visibleCount} · লুকানো {hiddenCount}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                        বান্ডেল আকার
                      </div>
                      <div className="text-[18px] font-bold font-mono tabular-nums text-[var(--color-text-primary)]">
                        {previewBundle
                          ? `${(previewBundle.totalBytes / 1024).toFixed(1)} KB`
                          : catalogMeta
                            ? `${(catalogMeta.docBytes / 1024).toFixed(1)} KB`
                            : '0 KB'}
                      </div>
                    </div>

                    <div className="space-y-0.5">
                      <div className="text-[11px] font-semibold text-[var(--color-text-muted)]">
                        চাঙ্ক-সংখ্যা
                      </div>
                      <div className="text-[18px] font-bold font-mono tabular-nums text-[var(--color-text-primary)]">
                        {catalogMeta?.chunkCount ?? 0}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)]">
                        {(catalogMeta?.chunkCount ?? 0) === 0 ? 'একক ডকুমেন্ট' : 'বিভক্ত চাঙ্ক'}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 pt-4 border-t border-[var(--color-border-subtle)] flex flex-wrap items-center justify-between gap-3">
                    <div className="text-[12px] text-[var(--color-text-muted)] font-mono truncate">
                      Hash: {catalogMeta?.hash ? `${catalogMeta.hash.slice(0, 12)}...` : 'তৈরি হয়নি'}
                    </div>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void handleManualRebuild()}
                      isLoading={rebuilding}
                      disabled={rebuilding || cooldownLeft > 0}
                      leftIcon={<RefreshCw size={14} />}
                      className="sm-btn-press whitespace-nowrap"
                    >
                      {cooldownLeft > 0
                        ? `অপেক্ষা করুন (${cooldownLeft}স)`
                        : 'এখনই হালনাগাদ করুন'}
                    </Button>
                  </div>
                </section>

                <section className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
                  <h2 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                    বান্ডেল সমস্যা-পরীক্ষা
                  </h2>
                  {catalogIssues.length === 0 ? (
                    <div className="flex items-center gap-2 text-[13px] text-[var(--color-success-text)]">
                      <CheckCircle2 size={16} />
                      <span>সব দৃশ্যমান পণ্যে ছবি, দাম এবং ভ্যারিয়েন্ট ঠিক আছে।</span>
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--color-border-subtle)]">
                      {catalogIssues.map((issue) => (
                        <div
                          key={issue.productId}
                          className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px]"
                        >
                          <span className="font-semibold text-[var(--color-text-primary)]">
                            {issue.productName}
                          </span>
                          <span className="text-[12px] text-[var(--color-warning-text)]">
                            {issue.issues.map((code) => ISSUE_LABELS[code]).join(' · ')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                      বাদ পড়া পণ্য
                    </h2>
                    <span className="text-[12px] font-mono tabular-nums text-[var(--color-text-muted)]">
                      {cachedProducts.length === 0
                        ? 'পণ্য লোড হয়নি'
                        : `মোট ${cachedProducts.length}টির মধ্যে ${excludedProducts.length}টি বাদ`}
                    </span>
                  </div>
                  {cachedProducts.length === 0 ? (
                    <p className="text-[13px] text-[var(--color-text-muted)]">
                      পণ্য তালিকা এখনো ক্যাশে নেই — ওপরে &ldquo;এখনই হালনাগাদ করুন&rdquo; চাপলে সব পণ্য যাচাই হবে।
                    </p>
                  ) : excludedProducts.length === 0 ? (
                    <div className="flex items-center gap-2 text-[13px] text-[var(--color-success-text)]">
                      <CheckCircle2 size={16} />
                      <span>কোনো পণ্য বাদ পড়েনি — সব পণ্য GZ ক্যাটালগে অন্তর্ভুক্ত হয়েছে।</span>
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-[var(--color-border-subtle)] pr-1">
                      {excludedProducts.map((item, idx) => (
                        <div
                          key={item.id || `no-id-${idx}`}
                          className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px]"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="font-semibold text-[var(--color-text-primary)] break-words">
                              {item.name}
                            </span>
                            {item.id && (
                              <span className="ml-2 text-[11px] font-mono text-[var(--color-text-muted)]">
                                #{item.id.slice(0, 8)}
                              </span>
                            )}
                          </div>
                          <span className="text-[12px] font-medium text-[var(--color-warning-text)] text-right">
                            {item.reasonLabelsBn.join(' · ')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bulk Visibility Confirm Modal (SafeModalPortal) */}
      <SafeModalPortal
        isOpen={bulkConfirmMode !== null}
        onClose={() => setBulkConfirmMode(null)}
        fallbackTitle="নিশ্চিতকরণ দেখানো যায়নি"
      >
        {bulkConfirmMode !== null && (
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
            onClick={() => setBulkConfirmMode(null)}
          >
            <div
              className="sm-glass-card w-full max-w-sm rounded-2xl p-5 space-y-4 shadow-2xl border border-[var(--color-border-primary)]"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                {bulkConfirmMode === 'show_all'
                  ? 'সব পণ্য সাইটে দেখাবেন?'
                  : 'সব পণ্য সাইট থেকে লুকাবেন?'}
              </h3>
              <p className="text-[13px] text-[var(--color-text-muted)]">
                {bulkConfirmMode === 'show_all'
                  ? 'সব যোগ্য GZ পণ্য দৃশ্যমান হবে। কার্যকর করতে পরে "সংরক্ষণ" বোতামে চাপুন।'
                  : 'সব GZ পণ্য hiddenProductIds-এ যাবে এবং সংরক্ষণ করলে ওয়েবসাইটের ক্যাটালগ খালি হবে।'}
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setBulkConfirmMode(null)}>
                  বাতিল
                </Button>
                <Button
                  variant={bulkConfirmMode === 'hide_all' ? 'danger' : 'primary'}
                  size="sm"
                  onClick={handleConfirmBulkVisibility}
                >
                  নিশ্চিত করুন
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
};

export default WebsiteSettingsView;
