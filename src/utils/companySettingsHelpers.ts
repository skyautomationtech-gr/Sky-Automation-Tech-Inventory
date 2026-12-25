import type { CompanySettings, SubBrand } from '../types';
import {
  DEFAULT_PUBLIC_APP_URL,
  DEFAULT_TRACKING_AUTO_EXPIRY_DAYS,
  DEFAULT_TRACKING_SHARE_TEMPLATE_BN,
  DEFAULT_TRACKING_SHARE_TEMPLATE_EN,
} from '../preOrders/tracking';
import { DEFAULT_PARENT_CREDIT_LINE, PARENT_COMPANY_NAME } from './subBrands';
import { resolveAppLogoUrl } from './brandLogos';
import {
  type CompanyDateFormat,
  type CompanyDigitLanguage,
  normalizeCurrencySymbol,
  normalizeDateFormat,
  normalizeDigitLanguage,
  normalizeWeekStartDay,
} from './dhakaDate';

export type CompanySettingsTabId =
  | 'main'
  | 'subbrands'
  | 'invoice'
  | 'inventory'
  | 'tracking'
  | 'preview'
  | 'backup'
  | 'general'
  | 'system';

export type CompanySettingsRouteSlug =
  | 'parent'
  | 'brands'
  | 'invoice'
  | 'inventory'
  | 'tracking'
  | 'preview'
  | 'backup'
  | 'regional'
  | 'system';

export interface CompanySettingsNavItem {
  id: CompanySettingsTabId;
  routeSlug: CompanySettingsRouteSlug;
  route: string;
  num: string;
  label: string;
  sectionLabel: string;
}

export const COMPANY_SETTINGS_NAV_ITEMS: ReadonlyArray<CompanySettingsNavItem> = [
  { id: 'main', routeSlug: 'parent', route: '/settings/parent', num: '01', label: 'Parent Company (HQ)', sectionLabel: 'SECTION 1' },
  { id: 'subbrands', routeSlug: 'brands', route: '/settings/brands', num: '02', label: 'Selling Sub-Brands', sectionLabel: 'SECTION 2' },
  { id: 'invoice', routeSlug: 'invoice', route: '/settings/invoice', num: '03', label: 'Invoice & Payment', sectionLabel: 'SECTION 3' },
  { id: 'inventory', routeSlug: 'inventory', route: '/settings/inventory', num: '04', label: 'Inventory Thresholds', sectionLabel: 'SECTION 4' },
  { id: 'tracking', routeSlug: 'tracking', route: '/settings/tracking', num: '05', label: 'Public Tracking Portal', sectionLabel: 'SECTION 5' },
  { id: 'preview', routeSlug: 'preview', route: '/settings/preview', num: '06', label: 'Live Invoice Preview', sectionLabel: 'SECTION 6' },
  { id: 'backup', routeSlug: 'backup', route: '/settings/backup', num: '07', label: 'Data Backup & Export', sectionLabel: 'SECTION 7' },
  { id: 'general', routeSlug: 'regional', route: '/settings/regional', num: '08', label: 'General & Regional', sectionLabel: 'SECTION 8' },
  { id: 'system', routeSlug: 'system', route: '/settings/system', num: '09', label: 'System & Integrations', sectionLabel: 'SECTION 9' },
];

export const DEFAULT_SETTINGS_ROUTE_SLUG: CompanySettingsRouteSlug = 'parent';

export const SETTINGS_ROUTE_TO_TAB: Record<CompanySettingsRouteSlug, CompanySettingsTabId> = {
  parent: 'main',
  brands: 'subbrands',
  invoice: 'invoice',
  inventory: 'inventory',
  tracking: 'tracking',
  preview: 'preview',
  backup: 'backup',
  regional: 'general',
  system: 'system',
};

export const SETTINGS_TAB_TO_ROUTE: Record<CompanySettingsTabId, CompanySettingsRouteSlug> = {
  main: 'parent',
  subbrands: 'brands',
  invoice: 'invoice',
  inventory: 'inventory',
  tracking: 'tracking',
  preview: 'preview',
  backup: 'backup',
  general: 'regional',
  system: 'system',
};

export function normalizeSettingsRouteSlug(raw?: string | null): CompanySettingsRouteSlug {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return DEFAULT_SETTINGS_ROUTE_SLUG;
  if (clean in SETTINGS_ROUTE_TO_TAB) {
    return clean as CompanySettingsRouteSlug;
  }
  // Support legacy internal tab IDs cleanly
  if (clean in SETTINGS_TAB_TO_ROUTE) {
    return SETTINGS_TAB_TO_ROUTE[clean as CompanySettingsTabId];
  }
  return DEFAULT_SETTINGS_ROUTE_SLUG;
}

export function settingsTabFromRouteSlug(raw?: string | null): CompanySettingsTabId {
  return SETTINGS_ROUTE_TO_TAB[normalizeSettingsRouteSlug(raw)];
}

export function settingsRouteSlugFromTab(tabId: CompanySettingsTabId): CompanySettingsRouteSlug {
  return SETTINGS_TAB_TO_ROUTE[tabId] || DEFAULT_SETTINGS_ROUTE_SLUG;
}

export function getSettingsNavItemBySlug(raw?: string | null): CompanySettingsNavItem {
  const slug = normalizeSettingsRouteSlug(raw);
  return COMPANY_SETTINGS_NAV_ITEMS.find((item) => item.routeSlug === slug) || COMPANY_SETTINGS_NAV_ITEMS[0];
}

export interface ParsedSettingsRoute {
  isSettingsRoute: boolean;
  slug: CompanySettingsRouteSlug;
  tabId: CompanySettingsTabId;
}

export function parseSettingsRouteFromUrl(hrefOrLocation?: {
  pathname?: string;
  search?: string;
  hash?: string;
}): ParsedSettingsRoute | null {
  const loc =
    hrefOrLocation ||
    (typeof window !== 'undefined'
      ? window.location
      : { pathname: '/', search: '', hash: '' });

  const pathname = String(loc.pathname || '').replace(/\/+$/, '');
  const searchParams = new URLSearchParams(loc.search || '');
  const queryTab = (searchParams.get('tab') || searchParams.get('page') || '').trim().toLowerCase();
  const querySub = (searchParams.get('sub') || searchParams.get('settings') || '').trim().toLowerCase();
  const hashClean = String(loc.hash || '').replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();

  if (queryTab === 'settings') {
    const slug = normalizeSettingsRouteSlug(querySub);
    return { isSettingsRoute: true, slug, tabId: SETTINGS_ROUTE_TO_TAB[slug] };
  }

  if (pathname === '/settings' || pathname.startsWith('/settings/')) {
    const rest = pathname.slice('/settings'.length).replace(/^\/+/, '');
    const seg = rest.split('/')[0];
    const slug = normalizeSettingsRouteSlug(seg);
    return { isSettingsRoute: true, slug, tabId: SETTINGS_ROUTE_TO_TAB[slug] };
  }

  if (hashClean === 'settings' || hashClean.startsWith('settings/')) {
    const rest = hashClean.slice('settings'.length).replace(/^\/+/, '');
    const seg = rest.split('/')[0];
    const slug = normalizeSettingsRouteSlug(seg);
    return { isSettingsRoute: true, slug, tabId: SETTINGS_ROUTE_TO_TAB[slug] };
  }

  return null;
}

export function syncSettingsBrowserUrl(slug: CompanySettingsRouteSlug, replace = false): void {
  if (typeof window === 'undefined') return;
  try {
    const safeSlug = normalizeSettingsRouteSlug(slug);
    const url = new URL(window.location.href);
    url.searchParams.delete('tab');
    url.searchParams.delete('page');
    url.searchParams.delete('sub');
    url.searchParams.delete('settings');
    url.hash = '';
    const nextHref = `/settings/${safeSlug}${url.search}`;
    const currentHref = `${window.location.pathname}${window.location.search}`;
    if (currentHref === nextHref) return;
    if (replace) {
      window.history.replaceState({ tab: 'settings', subAction: safeSlug }, '', nextHref);
    } else {
      window.history.pushState({ tab: 'settings', subAction: safeSlug }, '', nextHref);
    }
  } catch {
    // ignore history API errors
  }
}

export function clearSettingsBrowserUrlIfActive(nextTab: string): void {
  if (typeof window === 'undefined') return;
  try {
    const pathname = window.location.pathname || '/';
    if (pathname === '/settings' || pathname.startsWith('/settings/')) {
      const url = new URL(window.location.href);
      url.pathname = '/';
      url.searchParams.delete('tab');
      url.searchParams.delete('sub');
      url.searchParams.delete('settings');
      window.history.pushState({ tab: nextTab }, '', `${url.pathname}${url.search}`);
    }
  } catch {
    // ignore history API errors
  }
}

export interface CompanySettingsFormSnapshot {
  companyName: string;
  tagline: string;
  address: string;
  phone: string;
  email: string;
  logoUrl: string;
  parentCreditLine: string;
  showParentCreditLine: boolean;
  bkashNagad: string;
  bankInfo: string;
  whatsappContact: string;
  invoiceTerms: string;
  brandPrefixes: Record<string, string>;
  lowStockThreshold: number;
  agingBucket1: number;
  agingBucket2: number;
  supplierTerms: string;
  publicAppUrl: string;
  trackingAutoExpiryEnabled: boolean;
  trackingAutoExpiryDays: number;
  defaultShowCourierTracking: boolean;
  showDeliveryAddressOnTracking: boolean;
  showMaskedPhoneOnTracking: boolean;
  trackingTemplateEn: string;
  trackingTemplateBn: string;
  weekStartDay: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  digitLanguage: CompanyDigitLanguage;
  dateFormat: CompanyDateFormat;
  currencySymbol: string;
}

export function buildCompanySettingsSnapshot(
  companySettings: CompanySettings | null,
  sellingBrands: SubBrand[]
): CompanySettingsFormSnapshot {
  const brandPrefixes: Record<string, string> = {};
  for (const sb of sellingBrands) {
    brandPrefixes[sb.shortCode] =
      companySettings?.prefixes?.[sb.shortCode] ||
      sb.invoicePrefix ||
      `${sb.shortCode}-INV`;
  }

  return {
    companyName: companySettings?.companyName || PARENT_COMPANY_NAME,
    tagline: companySettings?.footerTagline || 'Smart solutions, better future',
    address: companySettings?.address || 'House #12, Road #3, Block-A, Banasree, Dhaka',
    phone: companySettings?.phone || '01577351518',
    email: companySettings?.email || 'skyautomationtech@gmail.com',
    logoUrl: resolveAppLogoUrl(companySettings?.logoUrl),
    parentCreditLine: companySettings?.parentCreditLine || DEFAULT_PARENT_CREDIT_LINE,
    showParentCreditLine: companySettings?.showParentCreditLine ?? true,
    bkashNagad:
      companySettings?.paymentMethodsInfo?.bkashNagad ||
      companySettings?.phone ||
      '01577351518',
    bankInfo: companySettings?.paymentMethodsInfo?.bankInfo || 'DBBL - 105.***.***.18',
    whatsappContact:
      companySettings?.paymentMethodsInfo?.whatsappContact ||
      companySettings?.phone ||
      '01577351518',
    invoiceTerms:
      companySettings?.invoiceTerms ||
      'Goods once sold are non-refundable. Please verify items at delivery.',
    brandPrefixes,
    lowStockThreshold: Number(companySettings?.defaultReorderThreshold || 5),
    agingBucket1: Number(companySettings?.agingThresholds?.bucket1MaxDays || 15),
    agingBucket2: Number(companySettings?.agingThresholds?.bucket2MaxDays || 30),
    supplierTerms:
      companySettings?.supplierTermsNote || 'Standard payment terms: Net 15 days.',
    publicAppUrl: companySettings?.publicAppUrl ?? DEFAULT_PUBLIC_APP_URL,
    trackingAutoExpiryEnabled: companySettings?.trackingAutoExpiryEnabled ?? true,
    trackingAutoExpiryDays: Number(
      companySettings?.trackingAutoExpiryDays || DEFAULT_TRACKING_AUTO_EXPIRY_DAYS
    ),
    defaultShowCourierTracking: Boolean(companySettings?.defaultShowCourierTracking),
    showDeliveryAddressOnTracking: companySettings?.showDeliveryAddressOnTracking ?? true,
    showMaskedPhoneOnTracking: companySettings?.showMaskedPhoneOnTracking ?? true,
    trackingTemplateEn:
      companySettings?.trackingShareTemplates?.en || DEFAULT_TRACKING_SHARE_TEMPLATE_EN,
    trackingTemplateBn:
      companySettings?.trackingShareTemplates?.bn || DEFAULT_TRACKING_SHARE_TEMPLATE_BN,
    weekStartDay: normalizeWeekStartDay(companySettings?.weekStartDay),
    digitLanguage: normalizeDigitLanguage(companySettings?.digitLanguage),
    dateFormat: normalizeDateFormat(companySettings?.dateFormat),
    currencySymbol: normalizeCurrencySymbol(companySettings?.currencySymbol),
  };
}

export function countCompanySettingsChanges(
  baseline: CompanySettingsFormSnapshot,
  draft: CompanySettingsFormSnapshot
): number {
  let count = 0;

  const stringFields: Array<
    Exclude<
      keyof CompanySettingsFormSnapshot,
      | 'showParentCreditLine'
      | 'brandPrefixes'
      | 'lowStockThreshold'
      | 'agingBucket1'
      | 'agingBucket2'
      | 'trackingAutoExpiryEnabled'
      | 'trackingAutoExpiryDays'
      | 'defaultShowCourierTracking'
      | 'showDeliveryAddressOnTracking'
      | 'showMaskedPhoneOnTracking'
      | 'weekStartDay'
    >
  > = [
    'companyName',
    'tagline',
    'address',
    'phone',
    'email',
    'logoUrl',
    'parentCreditLine',
    'bkashNagad',
    'bankInfo',
    'whatsappContact',
    'invoiceTerms',
    'supplierTerms',
    'publicAppUrl',
    'trackingTemplateEn',
    'trackingTemplateBn',
    'digitLanguage',
    'dateFormat',
    'currencySymbol',
  ];

  for (const key of stringFields) {
    if (String(baseline[key] ?? '') !== String(draft[key] ?? '')) {
      count += 1;
    }
  }

  const boolFields: Array<
    | 'showParentCreditLine'
    | 'trackingAutoExpiryEnabled'
    | 'defaultShowCourierTracking'
    | 'showDeliveryAddressOnTracking'
    | 'showMaskedPhoneOnTracking'
  > = [
    'showParentCreditLine',
    'trackingAutoExpiryEnabled',
    'defaultShowCourierTracking',
    'showDeliveryAddressOnTracking',
    'showMaskedPhoneOnTracking',
  ];

  for (const key of boolFields) {
    if (Boolean(baseline[key]) !== Boolean(draft[key])) {
      count += 1;
    }
  }

  const numFields: Array<
    'lowStockThreshold' | 'agingBucket1' | 'agingBucket2' | 'trackingAutoExpiryDays' | 'weekStartDay'
  > = [
    'lowStockThreshold',
    'agingBucket1',
    'agingBucket2',
    'trackingAutoExpiryDays',
    'weekStartDay',
  ];

  for (const key of numFields) {
    if (Number(baseline[key]) !== Number(draft[key])) {
      count += 1;
    }
  }

  const allBrandCodes = new Set([
    ...Object.keys(baseline.brandPrefixes || {}),
    ...Object.keys(draft.brandPrefixes || {}),
  ]);
  for (const code of allBrandCodes) {
    const a = String(baseline.brandPrefixes?.[code] || '').trim().toUpperCase();
    const b = String(draft.brandPrefixes?.[code] || '').trim().toUpperCase();
    if (a !== b) {
      count += 1;
    }
  }

  return count;
}

export function getDirtyTabs(
  baseline: CompanySettingsFormSnapshot,
  draft: CompanySettingsFormSnapshot,
  hasPendingLogo = false
): Set<CompanySettingsTabId> {
  const dirty = new Set<CompanySettingsTabId>();

  if (
    hasPendingLogo ||
    String(baseline.companyName ?? '') !== String(draft.companyName ?? '') ||
    String(baseline.tagline ?? '') !== String(draft.tagline ?? '') ||
    String(baseline.address ?? '') !== String(draft.address ?? '') ||
    String(baseline.phone ?? '') !== String(draft.phone ?? '') ||
    String(baseline.email ?? '') !== String(draft.email ?? '') ||
    String(baseline.logoUrl ?? '') !== String(draft.logoUrl ?? '') ||
    String(baseline.parentCreditLine ?? '') !== String(draft.parentCreditLine ?? '') ||
    Boolean(baseline.showParentCreditLine) !== Boolean(draft.showParentCreditLine)
  ) {
    dirty.add('main');
  }

  let invoiceDirty =
    String(baseline.bkashNagad ?? '') !== String(draft.bkashNagad ?? '') ||
    String(baseline.bankInfo ?? '') !== String(draft.bankInfo ?? '') ||
    String(baseline.whatsappContact ?? '') !== String(draft.whatsappContact ?? '') ||
    String(baseline.invoiceTerms ?? '') !== String(draft.invoiceTerms ?? '');

  if (!invoiceDirty) {
    const allBrandCodes = new Set([
      ...Object.keys(baseline.brandPrefixes || {}),
      ...Object.keys(draft.brandPrefixes || {}),
    ]);
    for (const code of allBrandCodes) {
      const a = String(baseline.brandPrefixes?.[code] || '').trim().toUpperCase();
      const b = String(draft.brandPrefixes?.[code] || '').trim().toUpperCase();
      if (a !== b) {
        invoiceDirty = true;
        break;
      }
    }
  }
  if (invoiceDirty) {
    dirty.add('invoice');
  }

  if (
    Number(baseline.lowStockThreshold) !== Number(draft.lowStockThreshold) ||
    Number(baseline.agingBucket1) !== Number(draft.agingBucket1) ||
    Number(baseline.agingBucket2) !== Number(draft.agingBucket2) ||
    String(baseline.supplierTerms ?? '') !== String(draft.supplierTerms ?? '')
  ) {
    dirty.add('inventory');
  }

  if (
    String(baseline.publicAppUrl ?? '') !== String(draft.publicAppUrl ?? '') ||
    Boolean(baseline.trackingAutoExpiryEnabled) !== Boolean(draft.trackingAutoExpiryEnabled) ||
    Number(baseline.trackingAutoExpiryDays) !== Number(draft.trackingAutoExpiryDays) ||
    Boolean(baseline.defaultShowCourierTracking) !== Boolean(draft.defaultShowCourierTracking) ||
    Boolean(baseline.showDeliveryAddressOnTracking) !== Boolean(draft.showDeliveryAddressOnTracking) ||
    Boolean(baseline.showMaskedPhoneOnTracking) !== Boolean(draft.showMaskedPhoneOnTracking) ||
    String(baseline.trackingTemplateEn ?? '') !== String(draft.trackingTemplateEn ?? '') ||
    String(baseline.trackingTemplateBn ?? '') !== String(draft.trackingTemplateBn ?? '')
  ) {
    dirty.add('tracking');
  }

  if (
    Number(baseline.weekStartDay) !== Number(draft.weekStartDay) ||
    String(baseline.digitLanguage ?? '') !== String(draft.digitLanguage ?? '') ||
    String(baseline.dateFormat ?? '') !== String(draft.dateFormat ?? '') ||
    String(baseline.currencySymbol ?? '') !== String(draft.currencySymbol ?? '')
  ) {
    dirty.add('general');
  }

  return dirty;
}

export type BackupFreshnessLevel = 'fresh' | 'warning' | 'danger';

export interface BackupFreshnessInfo {
  level: BackupFreshnessLevel;
  daysAgo: number | null;
  label: string;
}

export function computeBackupFreshness(
  lastBackupTs: number | null | undefined,
  nowMs: number = Date.now()
): BackupFreshnessInfo {
  if (!lastBackupTs || !Number.isFinite(lastBackupTs) || lastBackupTs <= 0) {
    return {
      level: 'danger',
      daysAgo: null,
      label: 'No backup recorded yet on this device',
    };
  }
  const diffMs = Math.max(0, nowMs - lastBackupTs);
  const daysAgo = Math.floor(diffMs / 86_400_000);
  if (daysAgo > 30) {
    return {
      level: 'danger',
      daysAgo,
      label: `Backup overdue (${daysAgo} days ago)`,
    };
  }
  if (daysAgo > 7) {
    return {
      level: 'warning',
      daysAgo,
      label: `Backup recommended (${daysAgo} days ago)`,
    };
  }
  return {
    level: 'fresh',
    daysAgo,
    label: daysAgo === 0 ? 'Backed up today' : `Backed up ${daysAgo} day${daysAgo === 1 ? '' : 's'} ago`,
  };
}

export interface DeviceCacheStats {
  cacheKeyCount: number;
  syncTimestampCount: number;
  totalBytes: number;
  localEpoch: number | null;
}

export function readLocalDeviceCacheStats(storage?: {
  length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
} | null): DeviceCacheStats {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;

  if (!targetStorage) {
    return { cacheKeyCount: 0, syncTimestampCount: 0, totalBytes: 0, localEpoch: null };
  }

  let cacheKeyCount = 0;
  let syncTimestampCount = 0;
  let totalBytes = 0;
  let localEpoch: number | null = null;

  try {
    for (let i = 0; i < targetStorage.length; i += 1) {
      const k = targetStorage.key(i);
      if (!k) continue;
      const v = targetStorage.getItem(k) || '';
      if (k === 'sat_data_epoch_applied') {
        const parsed = Number(v);
        localEpoch = Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
      }
      if (k.startsWith('sat_cache_')) {
        cacheKeyCount += 1;
        totalBytes += (k.length + v.length) * 2;
      } else if (k.startsWith('sat_sync_ts_')) {
        syncTimestampCount += 1;
        totalBytes += (k.length + v.length) * 2;
      }
    }
  } catch {
    // ignore storage access errors
  }

  return { cacheKeyCount, syncTimestampCount, totalBytes, localEpoch };
}
