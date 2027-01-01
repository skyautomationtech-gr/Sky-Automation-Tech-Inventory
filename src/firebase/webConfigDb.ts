import { doc, getDoc, setDoc } from './meteredFirestore';
import { db } from './config';
import { sanitizeData } from './sessionProfile';
import { perfTrackRead, perfTrackWrite } from '../utils/perfLogger';
import { roundMoney2 } from '../finance/format';
import {
  DEFAULT_WEB_STORE_SETTINGS,
  DEFAULT_WEB_STORE_VISIBILITY,
  type WebPaymentAccountType,
  type WebPaymentMethod,
  type WebPaymentMethodType,
  type WebStoreSettings,
  type WebStoreVisibilityConfig,
} from '../types/webStore';

export const WEB_CONFIG_COLLECTION = 'web_config';
export const WEB_CONFIG_SETTINGS_DOC = 'settings';
export const WEB_CONFIG_VISIBILITY_DOC = 'visibility';

const ALLOWED_METHOD_TYPES = new Set<WebPaymentMethodType>([
  'bkash',
  'nagad',
  'rocket',
  'upay',
  'bank',
  'other',
]);

const ALLOWED_ACCOUNT_TYPES = new Set<WebPaymentAccountType>([
  'personal',
  'merchant',
  'agent',
]);

function safeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function safeNonNegativeNumber(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return num;
}

function normalizePaymentMethod(raw: any, index: number): WebPaymentMethod | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawType = safeString(raw.type).toLowerCase() as WebPaymentMethodType;
  const type: WebPaymentMethodType = ALLOWED_METHOD_TYPES.has(rawType) ? rawType : 'other';
  const rawAccType = safeString(raw.accountType).toLowerCase() as WebPaymentAccountType;
  const accountType: WebPaymentAccountType = ALLOWED_ACCOUNT_TYPES.has(rawAccType)
    ? rawAccType
    : 'personal';
  const id = safeString(raw.id) || `method_${index + 1}`;
  return {
    id,
    type,
    label: safeString(raw.label) || type.toUpperCase(),
    accountNumber: safeString(raw.accountNumber),
    accountType,
    instructions: safeString(raw.instructions),
    enabled: raw.enabled === true,
  };
}

export function normalizeWebStoreSettings(
  raw?: Partial<WebStoreSettings> | Record<string, any> | null
): WebStoreSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_WEB_STORE_SETTINGS,
      cod: { ...DEFAULT_WEB_STORE_SETTINGS.cod },
      methods: [],
      banglaQr: { ...DEFAULT_WEB_STORE_SETTINGS.banglaQr },
      delivery: { ...DEFAULT_WEB_STORE_SETTINGS.delivery },
      contact: { ...DEFAULT_WEB_STORE_SETTINGS.contact },
    };
  }

  const methods: WebPaymentMethod[] = Array.isArray(raw.methods)
    ? raw.methods
        .map((m, idx) => normalizePaymentMethod(m, idx))
        .filter((m): m is WebPaymentMethod => Boolean(m))
    : [];

  const freeAboveRaw = raw.delivery?.freeAbove;
  const freeAboveParsed =
    freeAboveRaw === null || freeAboveRaw === undefined || freeAboveRaw === ''
      ? null
      : Number(freeAboveRaw);
  const freeAbove =
    freeAboveParsed !== null && Number.isFinite(freeAboveParsed) && freeAboveParsed >= 0
      ? roundMoney2(freeAboveParsed)
      : null;

  return {
    enabled: raw.enabled === true,
    cod: {
      enabled: raw.cod?.enabled !== false,
    },
    methods,
    banglaQr: {
      enabled: raw.banglaQr?.enabled === true,
      imageUrl: safeString(raw.banglaQr?.imageUrl),
      caption: safeString(raw.banglaQr?.caption),
    },
    delivery: {
      insideDhaka: roundMoney2(
        safeNonNegativeNumber(
          raw.delivery?.insideDhaka,
          DEFAULT_WEB_STORE_SETTINGS.delivery.insideDhaka
        )
      ),
      outsideDhaka: roundMoney2(
        safeNonNegativeNumber(
          raw.delivery?.outsideDhaka,
          DEFAULT_WEB_STORE_SETTINGS.delivery.outsideDhaka
        )
      ),
      freeAbove,
    },
    contact: {
      whatsapp: safeString(raw.contact?.whatsapp),
      phone: safeString(raw.contact?.phone),
    },
    notice: safeString(raw.notice),
    updatedAt: safeNonNegativeNumber(raw.updatedAt, 0),
  };
}

export function normalizeWebStoreVisibility(
  raw?: Partial<WebStoreVisibilityConfig> | Record<string, any> | null
): WebStoreVisibilityConfig {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.hiddenProductIds)) {
    return { hiddenProductIds: [] };
  }
  const uniqueIds = Array.from(
    new Set(
      raw.hiddenProductIds
        .map((id) => safeString(id))
        .filter(Boolean)
    )
  );
  return { hiddenProductIds: uniqueIds };
}

let cachedVisibility: WebStoreVisibilityConfig | null = null;

export function getCachedWebStoreVisibility(): WebStoreVisibilityConfig | null {
  return cachedVisibility
    ? { hiddenProductIds: [...cachedVisibility.hiddenProductIds] }
    : null;
}

export function setCachedWebStoreVisibility(config: WebStoreVisibilityConfig | null): void {
  cachedVisibility = config ? normalizeWebStoreVisibility(config) : null;
}

/**
 * One-time read of `web_config/settings` (zero listeners).
 * Returns safe default settings when the document does not yet exist.
 */
export async function getWebStoreSettings(): Promise<WebStoreSettings> {
  const ref = doc(db, WEB_CONFIG_COLLECTION, WEB_CONFIG_SETTINGS_DOC);
  const snap = await getDoc(ref);
  perfTrackRead('webConfig/getSettings', 1);
  if (!snap.exists()) {
    return normalizeWebStoreSettings(null);
  }
  return normalizeWebStoreSettings(snap.data() as Record<string, any>);
}

/**
 * Writes normalized `web_config/settings` (Admin/Super Admin only per rules).
 */
export async function saveWebStoreSettings(
  settings: Partial<WebStoreSettings>
): Promise<WebStoreSettings> {
  const normalized = normalizeWebStoreSettings({
    ...settings,
    updatedAt: Date.now(),
  });
  const ref = doc(db, WEB_CONFIG_COLLECTION, WEB_CONFIG_SETTINGS_DOC);
  await setDoc(ref, sanitizeData(normalized));
  perfTrackWrite('webConfig/saveSettings', 1);
  return normalized;
}

/**
 * One-time read of `web_config/visibility` (Admin/Super Admin only, zero listeners).
 * Returns `{ hiddenProductIds: [] }` when the document does not yet exist.
 */
export async function getWebStoreVisibility(options?: {
  forceRefresh?: boolean;
}): Promise<WebStoreVisibilityConfig> {
  if (!options?.forceRefresh && cachedVisibility) {
    return { hiddenProductIds: [...cachedVisibility.hiddenProductIds] };
  }
  const ref = doc(db, WEB_CONFIG_COLLECTION, WEB_CONFIG_VISIBILITY_DOC);
  const snap = await getDoc(ref);
  perfTrackRead('webConfig/getVisibility', 1);
  const normalized = snap.exists()
    ? normalizeWebStoreVisibility(snap.data() as Record<string, any>)
    : { ...DEFAULT_WEB_STORE_VISIBILITY, hiddenProductIds: [] };
  cachedVisibility = normalized;
  return { hiddenProductIds: [...normalized.hiddenProductIds] };
}

/**
 * Writes normalized `web_config/visibility` (Admin/Super Admin only per rules)
 * and updates session cache.
 */
export async function saveWebStoreVisibility(
  visibility: Partial<WebStoreVisibilityConfig>
): Promise<WebStoreVisibilityConfig> {
  const normalized = normalizeWebStoreVisibility(visibility);
  const ref = doc(db, WEB_CONFIG_COLLECTION, WEB_CONFIG_VISIBILITY_DOC);
  await setDoc(ref, sanitizeData(normalized));
  perfTrackWrite('webConfig/saveVisibility', 1);
  cachedVisibility = normalized;
  return { hiddenProductIds: [...normalized.hiddenProductIds] };
}
