import {
  MAX_PRE_ORDER_ITEMS,
  isValidBdPhone,
  normalizeBdPhone,
} from './constants';
import { calculatePreOrderFinancials, roundMoney, toPaisa } from './calculations';
import type {
  CompanySettings,
  Customer,
  PreOrderItem,
  PreOrderPaymentMethod,
} from '../types';
import type { CreatePreOrderInput } from '../firebase/preOrderDb';

export type CreatePreOrderStepId = 1 | 2 | 3 | 4;

export interface WizardStepMeta {
  id: CreatePreOrderStepId;
  shortTitle: string;
  title: string;
  subtitle: string;
}

export const CREATE_PRE_ORDER_STEPS: readonly WizardStepMeta[] = [
  {
    id: 1,
    shortTitle: 'গ্রাহক',
    title: 'গ্রাহক তথ্য',
    subtitle: 'মোবাইল নম্বর দিয়ে বিদ্যমান গ্রাহক শনাক্ত করুন এবং ডেলিভারি ঠিকানা দিন',
  },
  {
    id: 2,
    shortTitle: 'পণ্য',
    title: 'পণ্য ও ভ্যারিয়েন্ট',
    subtitle: `এক বা একাধিক পণ্য যোগ করুন (সর্বোচ্চ ${MAX_PRE_ORDER_ITEMS}টি) • তৈরির সময় স্টক কাটে না`,
  },
  {
    id: 3,
    shortTitle: 'ডেলিভারি ও পেমেন্ট',
    title: 'ডেলিভারি, চার্জ ও পেমেন্ট',
    subtitle: 'ডেলিভারি চার্জ, ডিসকাউন্ট, অ্যাডভান্স, ব্র্যান্ড, সাপ্লায়ার ও নোট ঠিক করুন',
  },
  {
    id: 4,
    shortTitle: 'রিভিউ ও সেভ',
    title: 'রিভিউ ও সেভ',
    subtitle: 'সব তথ্য মিলিয়ে দেখে Pre-Order সংরক্ষণ করুন',
  },
] as const;

export interface WizardLineInput {
  itemId: string;
  linkedProductId: string;
  linkedVariantId: string;
  productName: string;
  category: string;
  sku: string;
  model: string;
  variant: string;
  color: string;
  qty: number;
  sellingUnitPrice: string;
  chinaUnitCost: string;
  notes: string;
  imagePreview: string;
  uploadedImageUrl: string;
  uploadedThumbUrl: string;
}

export interface CreatePreOrderValidationData {
  customerPhone: string;
  customerName: string;
  customerWhatsapp: string;
  whatsappSameAsPhone: boolean;
  customerAddress: string;
  lines: WizardLineInput[];
  canViewChinaCost: boolean;
  shippingCost: string;
  deliveryCharge: string;
  discount: string;
  advanceAmount: string;
  paymentMethod: PreOrderPaymentMethod;
  paymentRefNo: string;
  initDuplicateNeedsOverride: boolean;
  initDuplicateOverrideReason: string;
  orderDate: string;
  estimatedDeliveryDate: string;
  subtotal: number;
  totalAmount: number;
}

export function canJumpToWizardStep(
  targetStep: CreatePreOrderStepId,
  currentStep: CreatePreOrderStepId,
  maxValidatedStep: CreatePreOrderStepId
): boolean {
  if (targetStep === currentStep) return true;
  if (targetStep < currentStep) return true;
  return targetStep <= maxValidatedStep;
}

export function validateCreatePreOrderStep(
  step: CreatePreOrderStepId,
  data: CreatePreOrderValidationData
): Record<string, string> {
  const errors: Record<string, string> = {};

  if (step === 1) {
    const normPhone = normalizeBdPhone(data.customerPhone);
    if (!isValidBdPhone(normPhone)) {
      errors.customerPhone = 'Enter a valid Bangladesh mobile number (01XXXXXXXXX).';
    }
    if (!data.customerName.trim()) {
      errors.customerName = 'Customer name is required.';
    }
    if (!data.customerAddress.trim()) {
      errors.customerAddress = 'Delivery address is required.';
    }
    if (
      !data.whatsappSameAsPhone &&
      data.customerWhatsapp.trim() &&
      !isValidBdPhone(data.customerWhatsapp)
    ) {
      errors.customerWhatsapp = 'Enter a valid Bangladesh WhatsApp number (01XXXXXXXXX).';
    }
    return errors;
  }

  if (step === 2) {
    if (data.lines.length === 0) {
      errors.items = 'Add at least 1 product line item.';
    } else if (data.lines.length > MAX_PRE_ORDER_ITEMS) {
      errors.items = `Maximum ${MAX_PRE_ORDER_ITEMS} line items allowed.`;
    }

    data.lines.forEach((line, idx) => {
      if (!line.productName.trim()) {
        errors[`item_${line.itemId}_productName`] = `Item #${idx + 1}: Product name is required.`;
      }
      if (!Number.isFinite(line.qty) || line.qty < 1) {
        errors[`item_${line.itemId}_qty`] = `Item #${idx + 1}: Quantity must be at least 1.`;
      }
      if (!line.sellingUnitPrice || Number(line.sellingUnitPrice) <= 0) {
        errors[`item_${line.itemId}_sellingUnitPrice`] = `Item #${idx + 1}: Selling price must be > 0.`;
      }
      if (data.canViewChinaCost && Number(line.chinaUnitCost || 0) < 0) {
        errors[`item_${line.itemId}_chinaUnitCost`] = `Item #${idx + 1}: China cost cannot be negative.`;
      }
    });
    return errors;
  }

  if (step === 3) {
    const parsedDiscount = Number(data.discount || 0);
    const parsedAdvance = Number(data.advanceAmount || 0);

    if (data.canViewChinaCost && Number(data.shippingCost || 0) < 0) {
      errors.shippingCost = 'Shipping cost cannot be negative.';
    }
    if (Number(data.deliveryCharge || 0) < 0) {
      errors.deliveryCharge = 'Delivery charge cannot be negative.';
    }
    if (parsedDiscount < 0) {
      errors.discount = 'Discount cannot be negative.';
    } else if (toPaisa(parsedDiscount) > toPaisa(data.subtotal)) {
      errors.discount = 'Discount cannot exceed order subtotal.';
    }

    if (parsedAdvance < 0) {
      errors.advanceAmount = 'Advance payment cannot be negative.';
    } else if (toPaisa(parsedAdvance) > toPaisa(data.totalAmount)) {
      errors.advanceAmount = 'Advance payment cannot exceed total order amount.';
    }

    if (parsedAdvance > 0 && data.paymentMethod !== 'Cash' && !data.paymentRefNo.trim()) {
      errors.paymentRefNo = `Transaction ID is required for ${data.paymentMethod}.`;
    }
    if (
      parsedAdvance > 0 &&
      data.initDuplicateNeedsOverride &&
      !data.initDuplicateOverrideReason.trim()
    ) {
      errors.initDuplicateOverrideReason =
        'Admin override reason is required for a pending duplicate Transaction ID.';
    }

    if (data.estimatedDeliveryDate && data.orderDate && data.estimatedDeliveryDate < data.orderDate) {
      errors.estimatedDeliveryDate = 'Expected arrival date cannot be before order date.';
    }
    return errors;
  }

  return errors;
}

export function getFirstInvalidFieldKey(
  errors: Record<string, string>,
  lines: ReadonlyArray<{ itemId: string }>
): string | null {
  const orderedKeys: string[] = [
    'customerPhone',
    'customerName',
    'customerWhatsapp',
    'customerAddress',
    'items',
  ];

  for (const line of lines) {
    orderedKeys.push(`item_${line.itemId}_productName`);
    orderedKeys.push(`item_${line.itemId}_qty`);
    orderedKeys.push(`item_${line.itemId}_sellingUnitPrice`);
    orderedKeys.push(`item_${line.itemId}_chinaUnitCost`);
  }

  orderedKeys.push(
    'shippingCost',
    'deliveryCharge',
    'discount',
    'advanceAmount',
    'paymentRefNo',
    'initDuplicateOverrideReason',
    'estimatedDeliveryDate'
  );

  for (const key of orderedKeys) {
    if (errors[key]) return key;
  }

  const remaining = Object.keys(errors);
  return remaining.length > 0 ? remaining[0] : null;
}

export function findStepForFieldKey(fieldKey: string): CreatePreOrderStepId {
  if (
    fieldKey === 'customerPhone' ||
    fieldKey === 'customerName' ||
    fieldKey === 'customerWhatsapp' ||
    fieldKey === 'customerAddress'
  ) {
    return 1;
  }
  if (fieldKey === 'items' || fieldKey.startsWith('item_')) {
    return 2;
  }
  return 3;
}

export function extractLineIdFromFieldKey(fieldKey: string): string | null {
  if (!fieldKey.startsWith('item_')) return null;
  const match = fieldKey.match(/^item_(.+)_(productName|qty|sellingUnitPrice|chinaUnitCost)$/);
  return match ? match[1] : null;
}

export function validateAllCreatePreOrderSteps(data: CreatePreOrderValidationData): {
  errors: Record<string, string>;
  firstInvalidStep: CreatePreOrderStepId | null;
  firstInvalidFieldKey: string | null;
} {
  const s1 = validateCreatePreOrderStep(1, data);
  const s2 = validateCreatePreOrderStep(2, data);
  const s3 = validateCreatePreOrderStep(3, data);
  const errors = { ...s1, ...s2, ...s3 };
  const firstInvalidFieldKey = getFirstInvalidFieldKey(errors, data.lines);
  const firstInvalidStep = firstInvalidFieldKey
    ? findStepForFieldKey(firstInvalidFieldKey)
    : null;
  return { errors, firstInvalidStep, firstInvalidFieldKey };
}

export interface BuildCreatePreOrderPayloadParams {
  subBrand: string;
  existingCustomer: Pick<Customer, 'id' | 'customerId'> | null;
  customerName: string;
  customerPhone: string;
  customerWhatsapp: string;
  whatsappSameAsPhone: boolean;
  customerAddress: string;
  lines: WizardLineInput[];
  canViewChinaCost: boolean;
  canViewProfit: boolean;
  deliveryCharge: string;
  discount: string;
  shippingCost: string;
  orderDate: string;
  selectedSupplier?: { id: string; name: string } | null;
  supplierOrderRef: string;
  estimatedDeliveryDate: string;
  notes: string;
  internalNotes: string;
  idempotencyKey: string;
  companySettings?: CompanySettings | null;
  parsedAdvance: number;
  paymentMethod: PreOrderPaymentMethod;
  paymentRefNo: string;
  finalReceiptUrl: string;
  parsedReceivedTs: number;
  shouldVerify: boolean;
  initDuplicateOverrideReason: string;
  fallbackNowMs?: number;
}

/**
 * Pure builder reproducing the exact CreatePreOrderInput payload shape
 * so every field saved to Firestore stays 100% identical to the original form.
 */
export function buildCreatePreOrderPayload(
  params: BuildCreatePreOrderPayloadParams
): { payload: CreatePreOrderInput; itemsPayload: PreOrderItem[]; totalQty: number } {
  const itemsPayload: PreOrderItem[] = params.lines.map((line, idx) => {
    const q = Math.max(1, Math.round(Number(line.qty) || 1));
    const sp = roundMoney(Number(line.sellingUnitPrice) || 0);
    const chinaCost = params.canViewChinaCost ? roundMoney(Number(line.chinaUnitCost) || 0) : 0;
    const resolvedUrl =
      line.uploadedImageUrl ||
      (line.imagePreview && !line.imagePreview.startsWith('blob:') ? line.imagePreview : '');
    return {
      itemId: `item-${idx + 1}`,
      linkedProductId: line.linkedProductId || undefined,
      linkedVariantId: line.linkedVariantId || undefined,
      productName: line.productName.trim(),
      imageUrl: resolvedUrl,
      thumbUrl: line.uploadedThumbUrl || undefined,
      category: line.category.trim(),
      sku: line.sku.trim(),
      model: line.model.trim(),
      variant: line.variant.trim(),
      color: line.color.trim(),
      qty: q,
      chinaUnitCost: chinaCost,
      sellingUnitPrice: sp,
      lineTotal: roundMoney(q * sp),
      notes: line.notes.trim() || undefined,
    };
  });

  const primary = itemsPayload[0];
  const totalQty = itemsPayload.reduce((s, it) => s + it.qty, 0);
  const weightedChina =
    totalQty > 0
      ? roundMoney(
          itemsPayload.reduce((s, it) => s + (it.chinaUnitCost || 0) * it.qty, 0) / totalQty
        )
      : 0;

  const payload: CreatePreOrderInput = {
    subBrand: params.subBrand,
    subBrandId: params.subBrand,
    customerId: params.existingCustomer?.id,
    customerCode: params.existingCustomer?.customerId,
    customerName: params.customerName.trim(),
    customerPhone: normalizeBdPhone(params.customerPhone),
    customerWhatsapp: params.whatsappSameAsPhone
      ? normalizeBdPhone(params.customerPhone)
      : normalizeBdPhone(params.customerWhatsapp),
    customerAddress: params.customerAddress.trim(),
    items: itemsPayload,
    productName: primary.productName,
    category: primary.category || '',
    sku: primary.sku || '',
    model: primary.model || '',
    variant: primary.variant || '',
    color: primary.color || '',
    productImage: primary.imageUrl || '',
    productThumb: primary.thumbUrl || '',
    linkedProductId: primary.linkedProductId,
    linkedVariantId: primary.linkedVariantId,
    qty: totalQty,
    sellingUnitPrice: primary.sellingUnitPrice,
    deliveryCharge: Number(params.deliveryCharge || 0),
    discount: Number(params.discount || 0),
    chinaUnitCost: params.canViewChinaCost ? weightedChina : 0,
    shippingCost: params.canViewChinaCost ? Number(params.shippingCost || 0) : 0,
    orderDate: params.orderDate,
    supplierId: params.selectedSupplier?.id || '',
    supplierName: params.selectedSupplier?.name || '',
    supplierOrderRef: params.supplierOrderRef.trim(),
    estimatedDeliveryDate: params.estimatedDeliveryDate || '',
    notes: params.notes.trim(),
    internalNotes: params.canViewProfit ? params.internalNotes.trim() : '',
    idempotencyKey: params.idempotencyKey,
    companySettings: params.companySettings,
    initialAdvance:
      params.parsedAdvance > 0
        ? {
            amount: params.parsedAdvance,
            method: params.paymentMethod,
            referenceNo: params.paymentRefNo.trim(),
            receiptUrl: params.finalReceiptUrl || '',
            receivedAt: Number.isFinite(params.parsedReceivedTs)
              ? params.parsedReceivedTs
              : (params.fallbackNowMs ?? Date.now()),
            autoVerify: params.shouldVerify,
            duplicateOverrideReason: params.initDuplicateOverrideReason.trim() || undefined,
          }
        : undefined,
  };

  return { payload, itemsPayload, totalQty };
}

export function computeWizardFinancialsPreview(params: {
  lines: ReadonlyArray<Pick<WizardLineInput, 'itemId' | 'productName' | 'qty' | 'sellingUnitPrice' | 'chinaUnitCost'>>;
  canViewChinaCost: boolean;
  deliveryCharge: string;
  discount: string;
  shippingCost: string;
  advanceAmount: string;
  shouldVerify: boolean;
}) {
  const parsedShipping = params.canViewChinaCost ? Number(params.shippingCost || 0) : 0;
  const parsedDelivery = Number(params.deliveryCharge || 0);
  const parsedDiscount = Number(params.discount || 0);
  const parsedAdvance = Number(params.advanceAmount || 0);

  const calculationItems: PreOrderItem[] = params.lines.map((line) => {
    const q = Math.max(0, Math.round(Number(line.qty) || 0));
    const selling = Number.isFinite(Number(line.sellingUnitPrice))
      ? Math.max(0, Number(line.sellingUnitPrice) || 0)
      : 0;
    const china =
      params.canViewChinaCost && Number.isFinite(Number(line.chinaUnitCost))
        ? Math.max(0, Number(line.chinaUnitCost) || 0)
        : 0;
    return {
      itemId: line.itemId,
      productName: line.productName.trim() || 'Item',
      qty: q,
      sellingUnitPrice: selling,
      chinaUnitCost: china,
      lineTotal: roundMoney(q * selling),
    };
  });

  return calculatePreOrderFinancials({
    items: calculationItems,
    deliveryCharge: Number.isFinite(parsedDelivery) ? Math.max(0, parsedDelivery) : 0,
    discount: Number.isFinite(parsedDiscount) ? Math.max(0, parsedDiscount) : 0,
    shippingCost: Number.isFinite(parsedShipping) ? Math.max(0, parsedShipping) : 0,
    payments:
      parsedAdvance > 0
        ? [
            {
              type: 'advance',
              status: params.shouldVerify ? 'verified' : 'pending',
              amount: parsedAdvance,
            },
          ]
        : [],
  });
}
