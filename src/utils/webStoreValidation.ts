import { roundMoney2 } from '../finance/format';
import { normalizeSubBrandCode } from './subBrands';
import type { CompanySettings, Product, SubBrand, Variant } from '../types';
import type {
  PublicCatalogStockState,
  WebPaymentAccountType,
  WebPaymentMethod,
  WebPaymentMethodType,
  WebStoreSettings,
} from '../types/webStore';
import { filterPublicImageUrls, resolvePublicVariantStockState } from './publicCatalog';
import { resolveVariantSellingPrice } from './productVariants';

export const WEB_NOTICE_MAX_LEN = 150;
export const WEB_METHOD_INSTRUCTIONS_MAX_LEN = 200;
export const WEB_BANGLA_QR_CAPTION_MAX_LEN = 100;
export const WEB_DELIVERY_MIN = 0;
export const WEB_DELIVERY_MAX = 5000;
export const WEB_FREE_ABOVE_MAX = 1_000_000;
export const WEB_MAX_PAYMENT_METHODS = 20;

export const BD_PHONE_LOCAL_REGEX = /^01[3-9][0-9]{8}$/;

/**
 * Normalizes a Bangladeshi phone number to local 11-digit `01XXXXXXXXX` form when possible.
 * Accepts `+8801...`, `8801...`, spaces, and hyphens.
 */
export function normalizeBdPhoneInput(raw: string): string {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.startsWith('8801') && digits.length === 13) {
    return digits.slice(2);
  }
  if (digits.startsWith('01') && digits.length === 11) {
    return digits;
  }
  return digits;
}

export function isValidBdPhone(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return false;
  const normalized = normalizeBdPhoneInput(trimmed);
  return BD_PHONE_LOCAL_REGEX.test(normalized);
}

/**
 * Resolves default WhatsApp & phone pre-fill values from GZ sub-brand details or parent companySettings.
 */
export function getWebStoreDefaultContact(
  companySettings?: CompanySettings | null,
  subBrands?: SubBrand[] | null
): { whatsapp: string; phone: string } {
  const gzDoc = Array.isArray(subBrands)
    ? subBrands.find((b) => normalizeSubBrandCode(b.shortCode || b.id) === 'GZ')
    : undefined;
  const gzDetails = companySettings?.subBrandDetails?.GZ;

  const rawPhone =
    gzDoc?.phone ||
    gzDetails?.phone ||
    companySettings?.phone ||
    '';
  const rawWhatsapp =
    gzDoc?.whatsapp ||
    gzDetails?.whatsapp ||
    companySettings?.paymentMethodsInfo?.whatsappContact ||
    rawPhone ||
    '';

  const normPhone = normalizeBdPhoneInput(rawPhone);
  const normWhatsapp = normalizeBdPhoneInput(rawWhatsapp);
  return {
    phone: BD_PHONE_LOCAL_REGEX.test(normPhone) ? normPhone : rawPhone.trim(),
    whatsapp: BD_PHONE_LOCAL_REGEX.test(normWhatsapp) ? normWhatsapp : rawWhatsapp.trim(),
  };
}

export function isValidHttpsUrl(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function countActivePaymentMethods(settings: Pick<WebStoreSettings, 'cod' | 'methods' | 'banglaQr'>): number {
  let count = 0;
  if (settings.cod?.enabled) count += 1;
  if (Array.isArray(settings.methods)) {
    count += settings.methods.filter((m) => m && m.enabled).length;
  }
  if (settings.banglaQr?.enabled && isValidHttpsUrl(settings.banglaQr?.imageUrl || '')) {
    count += 1;
  }
  return count;
}

export function areDeliveryChargesValid(delivery: WebStoreSettings['delivery']): boolean {
  if (!delivery) return false;
  const inOk =
    typeof delivery.insideDhaka === 'number' &&
    Number.isFinite(delivery.insideDhaka) &&
    delivery.insideDhaka >= WEB_DELIVERY_MIN &&
    delivery.insideDhaka <= WEB_DELIVERY_MAX;
  const outOk =
    typeof delivery.outsideDhaka === 'number' &&
    Number.isFinite(delivery.outsideDhaka) &&
    delivery.outsideDhaka >= WEB_DELIVERY_MIN &&
    delivery.outsideDhaka <= WEB_DELIVERY_MAX;
  const freeOk =
    delivery.freeAbove === null ||
    (typeof delivery.freeAbove === 'number' &&
      Number.isFinite(delivery.freeAbove) &&
      delivery.freeAbove >= 0 &&
      delivery.freeAbove <= WEB_FREE_ABOVE_MAX);
  return inOk && outOk && freeOk;
}

export function canEnableWebStore(settings: WebStoreSettings): {
  allowed: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (countActivePaymentMethods(settings) < 1) {
    reasons.push('কমপক্ষে একটি পেমেন্ট পদ্ধতি (ক্যাশ অন ডেলিভারি, MFS/ব্যাংক, অথবা QR-ছবিসহ Bangla QR) সক্রিয় থাকতে হবে।');
  }
  if (!areDeliveryChargesValid(settings.delivery)) {
    reasons.push('ঢাকার ভেতরে ও বাইরে ডেলিভারি চার্জ ০ থেকে ৫,০০০ টাকার মধ্যে সেট থাকতে হবে।');
  }
  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

export function sanitizeDeliveryConfig(delivery: {
  insideDhaka: number | string;
  outsideDhaka: number | string;
  freeAbove: number | string | null | undefined;
}): WebStoreSettings['delivery'] {
  const inside = roundMoney2(Math.max(0, Number(delivery.insideDhaka) || 0));
  const outside = roundMoney2(Math.max(0, Number(delivery.outsideDhaka) || 0));
  const freeRaw = delivery.freeAbove;
  const freeEmpty = freeRaw === null || freeRaw === undefined || String(freeRaw).trim() === '';
  const freeAbove = freeEmpty ? null : roundMoney2(Math.max(0, Number(freeRaw) || 0));
  return {
    insideDhaka: inside,
    outsideDhaka: outside,
    freeAbove,
  };
}

export const PAYMENT_METHOD_TYPE_LABELS: Record<WebPaymentMethodType, string> = {
  bkash: 'bKash',
  nagad: 'Nagad',
  rocket: 'Rocket',
  upay: 'Upay',
  bank: 'ব্যাংক ট্রান্সফার',
  other: 'অন্যান্য',
};

export const PAYMENT_ACCOUNT_TYPE_LABELS: Record<WebPaymentAccountType, string> = {
  personal: 'Personal',
  merchant: 'Merchant',
  agent: 'Agent',
};

export function validatePaymentMethod(method: Partial<WebPaymentMethod>): string[] {
  const errors: string[] = [];
  const label = String(method.label || '').trim();
  const type = method.type || 'other';
  const accountNumber = String(method.accountNumber || '').trim();
  const instructions = String(method.instructions || '').trim();

  if (!label || label.length > 40) {
    errors.push('পদ্ধতির লেবেল ১–৪০ অক্ষরের মধ্যে হতে হবে।');
  }
  if (!accountNumber) {
    errors.push('অ্যাকাউন্ট নম্বর/তথ্য দিন।');
  } else if (type === 'bank' || type === 'other') {
    if (accountNumber.length > 120) {
      errors.push('অ্যাকাউন্ট তথ্য ১২০ অক্ষরের বেশি হতে পারবে না।');
    }
  } else {
    const digitsOnly = accountNumber.replace(/[\s-]/g, '');
    if (!/^\d{10,15}$/.test(digitsOnly)) {
      errors.push('MFS অ্যাকাউন্ট নম্বর ১০–১৫ অঙ্কের হতে হবে।');
    }
  }
  if (instructions.length > WEB_METHOD_INSTRUCTIONS_MAX_LEN) {
    errors.push(`নির্দেশনা সর্বোচ্চ ${WEB_METHOD_INSTRUCTIONS_MAX_LEN} অক্ষরের হতে পারবে।`);
  }
  return errors;
}

export function reorderPaymentMethods(
  methods: WebPaymentMethod[],
  index: number,
  direction: 'up' | 'down'
): WebPaymentMethod[] {
  const target = direction === 'up' ? index - 1 : index + 1;
  if (index < 0 || index >= methods.length || target < 0 || target >= methods.length) {
    return methods;
  }
  const next = [...methods];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

export function validateWebStoreSettings(settings: WebStoreSettings): string[] {
  const errors: string[] = [];

  if (settings.enabled) {
    const gate = canEnableWebStore(settings);
    if (!gate.allowed) {
      errors.push(...gate.reasons);
    }
  }

  const whatsapp = String(settings.contact?.whatsapp || '').trim();
  const phone = String(settings.contact?.phone || '').trim();
  if (whatsapp && !isValidBdPhone(whatsapp)) {
    errors.push('সঠিক বাংলাদেশি WhatsApp নম্বর দিন (যেমন: 017XXXXXXXX)।');
  }
  if (phone && !isValidBdPhone(phone)) {
    errors.push('সঠিক বাংলাদেশি ফোন নম্বর দিন (যেমন: 017XXXXXXXX)।');
  }

  if (String(settings.notice || '').length > WEB_NOTICE_MAX_LEN) {
    errors.push(`সাইটের নোটিশ সর্বোচ্চ ${WEB_NOTICE_MAX_LEN} অক্ষরের হতে পারবে।`);
  }

  if (!areDeliveryChargesValid(settings.delivery)) {
    errors.push('ডেলিভারি চার্জ ০ থেকে ৫,০০০ টাকার মধ্যে এবং ফ্রি ডেলিভারি সীমা সঠিক সংখ্যা হতে হবে।');
  }

  if (settings.methods.length > WEB_MAX_PAYMENT_METHODS) {
    errors.push(`সর্বোচ্চ ${WEB_MAX_PAYMENT_METHODS}টি পেমেন্ট পদ্ধতি যোগ করা যাবে।`);
  }

  for (const m of settings.methods) {
    const mErrs = validatePaymentMethod(m);
    if (mErrs.length > 0) {
      errors.push(`${m.label || m.type}: ${mErrs[0]}`);
    }
  }

  if (settings.banglaQr?.enabled) {
    if (!isValidHttpsUrl(settings.banglaQr.imageUrl || '')) {
      errors.push('Bangla QR চালু করতে একটি বৈধ HTTPS ছবি আপলোড বা লিংক দিন।');
    }
  } else if (settings.banglaQr?.imageUrl && !isValidHttpsUrl(settings.banglaQr.imageUrl)) {
    errors.push('Bangla QR ছবির লিংক অবশ্যই https:// দিয়ে শুরু হতে হবে।');
  }

  if (String(settings.banglaQr?.caption || '').length > WEB_BANGLA_QR_CAPTION_MAX_LEN) {
    errors.push(`Bangla QR ক্যাপশন সর্বোচ্চ ${WEB_BANGLA_QR_CAPTION_MAX_LEN} অক্ষরের হতে পারবে।`);
  }

  return errors;
}

export interface EligibleWebProductInfo {
  id: string;
  name: string;
  product: Product;
  priceFrom: number;
  priceTo: number;
  stockState: PublicCatalogStockState;
  images: string[];
  hasImage: boolean;
  hasDescription: boolean;
  activeVariantCount: number;
}

/**
 * Computes eligible GZ products strictly from an in-memory product array (ZERO Firestore reads).
 */
export function getEligibleWebProducts(
  products: Product[],
  subBrand: string = 'GZ'
): EligibleWebProductInfo[] {
  const target = normalizeSubBrandCode(subBrand) || 'GZ';
  const list: EligibleWebProductInfo[] = [];

  for (const p of products || []) {
    if (!p || !p.id) continue;
    if (normalizeSubBrandCode(p.subBrand || '') !== target) continue;
    const status = String(p.status || 'approved').trim().toLowerCase();
    if (status !== 'approved') continue;
    if (Boolean(p.archived)) continue;
    if (p.deletionStatus === 'pending_approval') continue;

    const activeVariants: Variant[] = Array.isArray(p.variants)
      ? p.variants.filter((v) => v && typeof v === 'object' && !v.inactive)
      : [];
    if (activeVariants.length === 0) continue;

    const prices = activeVariants.map((v) => Math.max(0, resolveVariantSellingPrice(p, v)));
    const priceFrom = prices.length > 0 ? Math.min(...prices) : 0;
    const priceTo = prices.length > 0 ? Math.max(...prices) : 0;

    const states = activeVariants.map((v) => resolvePublicVariantStockState(v));
    const stockState: PublicCatalogStockState = states.includes('in')
      ? 'in'
      : states.includes('low')
        ? 'low'
        : 'out';

    const images = filterPublicImageUrls(p);
    const hasDescription = Boolean(String(p.description || '').trim());

    list.push({
      id: p.id,
      name: String(p.name || 'Unnamed Product').trim(),
      product: p,
      priceFrom,
      priceTo,
      stockState,
      images,
      hasImage: images.length > 0,
      hasDescription,
      activeVariantCount: activeVariants.length,
    });
  }

  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export interface CatalogIssueItem {
  productId: string;
  productName: string;
  issues: Array<'missing_image' | 'zero_price' | 'no_variants'>;
}

export function analyzePublicCatalogIssues(
  products: Product[],
  hiddenProductIds: string[] = [],
  subBrand: string = 'GZ'
): CatalogIssueItem[] {
  const target = normalizeSubBrandCode(subBrand) || 'GZ';
  const hiddenSet = new Set((hiddenProductIds || []).map((id) => String(id || '').trim()).filter(Boolean));
  const out: CatalogIssueItem[] = [];

  for (const p of products || []) {
    if (!p || !p.id) continue;
    if (hiddenSet.has(p.id)) continue;
    if (normalizeSubBrandCode(p.subBrand || '') !== target) continue;
    const status = String(p.status || 'approved').trim().toLowerCase();
    if (status !== 'approved' || p.archived || p.deletionStatus === 'pending_approval') continue;

    const activeVariants = Array.isArray(p.variants)
      ? p.variants.filter((v) => v && typeof v === 'object' && !v.inactive)
      : [];
    const issues: CatalogIssueItem['issues'] = [];

    if (activeVariants.length === 0) {
      issues.push('no_variants');
    } else {
      const prices = activeVariants.map((v) => Math.max(0, resolveVariantSellingPrice(p, v)));
      if (prices.every((pr) => pr <= 0)) {
        issues.push('zero_price');
      }
    }

    if (filterPublicImageUrls(p).length === 0) {
      issues.push('missing_image');
    }

    if (issues.length > 0) {
      out.push({
        productId: p.id,
        productName: String(p.name || 'Unnamed Product').trim(),
        issues,
      });
    }
  }

  return out;
}
