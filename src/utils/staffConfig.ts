import { doc, getDoc, setDoc } from '../firebase/meteredFirestore';
import { db } from '../firebase/config';
import { sanitizeData } from '../firebase/sessionProfile';
import { perfTrackRead, perfTrackWrite } from './perfLogger';

export const STAFF_CONFIG_COLLECTION = 'staff_config';
export const ORDER_MESSAGE_CONFIG_DOC_ID = 'orderMessage';

export const ORDER_MESSAGE_PLACEHOLDERS = [
  '{customerName}',
  '{orderNo}',
  '{total}',
  '{items}',
  '{advance}',
  '{due}',
] as const;

export interface StaffOrderMessageTemplatePair {
  bn: string;
  en: string;
}

export interface StaffOrderMessageTemplates {
  orderSubmitted: StaffOrderMessageTemplatePair;
  orderConfirmed: StaffOrderMessageTemplatePair;
  orderRejected: StaffOrderMessageTemplatePair;
}

export interface StaffOrderMessageConfig {
  templates: StaffOrderMessageTemplates;
  updatedAt: number;
  updatedBy?: string;
}

export const DEFAULT_STAFF_ORDER_MESSAGE_TEMPLATES: StaffOrderMessageTemplates = {
  orderSubmitted: {
    bn: 'প্রিয় {customerName}, আপনার অর্ডার #{orderNo} জমা হয়েছে।\nপণ্য: {items}\nমোট: ৳{total} | অগ্রিম: ৳{advance} | বাকি: ৳{due}\nধন্যবাদ!',
    en: 'Dear {customerName}, your order #{orderNo} has been submitted.\nItems: {items}\nTotal: ৳{total} | Advance: ৳{advance} | Due: ৳{due}\nThank you!',
  },
  orderConfirmed: {
    bn: 'প্রিয় {customerName}, আপনার অর্ডার #{orderNo} কনফার্ম হয়েছে!\nপণ্য: {items}\nমোট: ৳{total} | অগ্রিম: ৳{advance} | বাকি: ৳{due}\nশীঘ্রই ডেলিভারির তথ্য জানানো হবে।',
    en: 'Dear {customerName}, your order #{orderNo} has been confirmed!\nItems: {items}\nTotal: ৳{total} | Advance: ৳{advance} | Due: ৳{due}\nWe will share delivery details shortly.',
  },
  orderRejected: {
    bn: 'প্রিয় {customerName}, দুঃখিত—আপনার অর্ডার #{orderNo} ({items}) বর্তমানে প্রসেস করা সম্ভব হয়নি। মোট: ৳{total}, অগ্রিম: ৳{advance}। বিস্তারিত জানতে আমাদের সাথে যোগাযোগ করুন।',
    en: 'Dear {customerName}, sorry—your order #{orderNo} ({items}) could not be processed at this time. Total: ৳{total}, Advance: ৳{advance}. Please contact us for details.',
  },
};

export function cloneDefaultOrderMessageTemplates(): StaffOrderMessageTemplates {
  return {
    orderSubmitted: { ...DEFAULT_STAFF_ORDER_MESSAGE_TEMPLATES.orderSubmitted },
    orderConfirmed: { ...DEFAULT_STAFF_ORDER_MESSAGE_TEMPLATES.orderConfirmed },
    orderRejected: { ...DEFAULT_STAFF_ORDER_MESSAGE_TEMPLATES.orderRejected },
  };
}

export function normalizeStaffOrderMessageTemplates(raw: any): StaffOrderMessageTemplates {
  const defaults = cloneDefaultOrderMessageTemplates();
  const src = raw && typeof raw === 'object' ? raw : {};
  const pickPair = (
    key: keyof StaffOrderMessageTemplates
  ): StaffOrderMessageTemplatePair => {
    const entry = src[key];
    if (!entry || typeof entry !== 'object') return defaults[key];
    return {
      bn: typeof entry.bn === 'string' && entry.bn.trim() ? entry.bn : defaults[key].bn,
      en: typeof entry.en === 'string' && entry.en.trim() ? entry.en : defaults[key].en,
    };
  };
  return {
    orderSubmitted: pickPair('orderSubmitted'),
    orderConfirmed: pickPair('orderConfirmed'),
    orderRejected: pickPair('orderRejected'),
  };
}

export function renderOrderMessageTemplate(
  template: string,
  vars: {
    customerName?: string;
    orderNo?: string;
    total?: string | number;
    items?: string;
    advance?: string | number;
    due?: string | number;
  }
): string {
  return String(template || '')
    .replaceAll('{customerName}', String(vars.customerName ?? ''))
    .replaceAll('{orderNo}', String(vars.orderNo ?? ''))
    .replaceAll('{total}', String(vars.total ?? ''))
    .replaceAll('{items}', String(vars.items ?? ''))
    .replaceAll('{advance}', String(vars.advance ?? ''))
    .replaceAll('{due}', String(vars.due ?? ''));
}

/**
 * Reads `staff_config/orderMessage` on demand (never called on page load).
 * If `createIfMissing` is true and the doc does not exist, seeds defaults ONCE
 * without ever overwriting an existing document.
 */
export async function loadStaffOrderMessageConfig(options?: {
  createIfMissing?: boolean;
  actorUid?: string;
}): Promise<{ exists: boolean; createdDefaults: boolean; config: StaffOrderMessageConfig }> {
  const ref = doc(db, STAFF_CONFIG_COLLECTION, ORDER_MESSAGE_CONFIG_DOC_ID);
  const snap = await getDoc(ref);
  perfTrackRead('staffConfig/loadOrderMessage', 1);

  if (snap.exists()) {
    const data = (snap.data() || {}) as Record<string, any>;
    return {
      exists: true,
      createdDefaults: false,
      config: {
        templates: normalizeStaffOrderMessageTemplates(data.templates),
        updatedAt: Number(data.updatedAt) || 0,
        ...(typeof data.updatedBy === 'string' ? { updatedBy: data.updatedBy } : {}),
      },
    };
  }

  const defaults: StaffOrderMessageConfig = {
    templates: cloneDefaultOrderMessageTemplates(),
    updatedAt: Date.now(),
    ...(options?.actorUid ? { updatedBy: options.actorUid } : {}),
  };

  if (options?.createIfMissing) {
    // Only reached when !snap.exists(); NEVER overwrites an existing document.
    await setDoc(ref, sanitizeData(defaults));
    perfTrackWrite('staffConfig/seedOrderMessageDefaults', 1);
    return {
      exists: true,
      createdDefaults: true,
      config: defaults,
    };
  }

  return {
    exists: false,
    createdDefaults: false,
    config: defaults,
  };
}

/**
 * Saves updated `staff_config/orderMessage` templates (Super Admin only).
 */
export async function saveStaffOrderMessageConfig(
  templates: StaffOrderMessageTemplates,
  actorUid?: string
): Promise<StaffOrderMessageConfig> {
  const ref = doc(db, STAFF_CONFIG_COLLECTION, ORDER_MESSAGE_CONFIG_DOC_ID);
  const payload: StaffOrderMessageConfig = {
    templates: normalizeStaffOrderMessageTemplates(templates),
    updatedAt: Date.now(),
    ...(actorUid ? { updatedBy: actorUid } : {}),
  };
  await setDoc(ref, sanitizeData(payload));
  perfTrackWrite('staffConfig/saveOrderMessage', 1);
  return payload;
}
