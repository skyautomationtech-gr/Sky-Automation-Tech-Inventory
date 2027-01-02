export type PublicCatalogStockState = 'in' | 'low' | 'out';

export type WebStoreSubBrand = 'GZ' | 'RTX';

export const WEB_STORE_SUPPORTED_SUB_BRANDS: readonly WebStoreSubBrand[] = ['GZ', 'RTX'] as const;

export const WEB_STORE_BOT_EMAIL = 'gadgetzu-web-bot@skyautomationtech.com';
export const WEB_BOT_UID_PLACEHOLDER = 'BOT_UID_PLACEHOLDER';

export interface PublicCatalogVariant {
  id: string;
  name: string;
  color?: string;
  model?: string;
  price: number;
  stockState: PublicCatalogStockState;
}

export interface PublicCatalogProduct {
  id: string;
  slug: string;
  name: string;
  categoryPath: string[];
  brand: string;
  description: string;
  images: string[];
  variants: PublicCatalogVariant[];
  priceFrom: number;
  priceTo: number;
  stockState: PublicCatalogStockState;
  createdAt: number;
}

export interface PublicCatalogDoc {
  version: 1;
  subBrand: string;
  updatedAt: number;
  hash: string;
  productCount: number;
  chunks?: number;
  products: PublicCatalogProduct[];
}

export interface PublicCatalogChunkDoc {
  version: 1;
  subBrand: string;
  updatedAt: number;
  hash: string;
  chunkIndex: number;
  totalChunks: number;
  productCount: number;
  products: PublicCatalogProduct[];
}

export type WebPaymentMethodType = 'bkash' | 'nagad' | 'rocket' | 'upay' | 'bank' | 'other';
export type WebPaymentAccountType = 'personal' | 'merchant' | 'agent';

export interface WebPaymentMethod {
  id: string;
  type: WebPaymentMethodType;
  label: string;
  accountNumber: string;
  accountType: WebPaymentAccountType;
  instructions: string;
  enabled: boolean;
}

export interface WebStoreBanglaQrConfig {
  enabled: boolean;
  imageUrl: string;
  caption: string;
}

export interface WebStoreDeliveryConfig {
  insideDhaka: number;
  outsideDhaka: number;
  freeAbove: number | null;
}

export interface WebStoreContactConfig {
  whatsapp: string;
  phone: string;
}

export interface WebStoreSettings {
  enabled: boolean;
  cod: {
    enabled: boolean;
  };
  methods: WebPaymentMethod[];
  banglaQr: WebStoreBanglaQrConfig;
  delivery: WebStoreDeliveryConfig;
  contact: WebStoreContactConfig;
  notice: string;
  updatedAt: number;
}

export interface WebStoreVisibilityConfig {
  hiddenProductIds: string[];
}

export type WebOrderStatus =
  | 'new'
  | 'confirmed'
  | 'processing'
  | 'shipped'
  | 'delivered'
  | 'cancelled'
  | 'rejected';

export interface WebOrderCustomer {
  name: string;
  phone: string;
  address: string;
  district: string;
  area?: string;
  note?: string;
}

export interface WebOrderItem {
  productId: string;
  variantId: string;
  name: string;
  variantName: string;
  qty: number;
  unitPrice: number;
}

export interface WebOrderPayment {
  method: string;
  status: 'pending';
  senderNumber?: string;
  trxId?: string;
  amountClaimed: number;
}

export interface WebOrder {
  id: string;
  orderNo: string;
  status: WebOrderStatus;
  createdAt: any;
  subBrand: WebStoreSubBrand;
  customer: WebOrderCustomer;
  /** Verified buyer Firebase Auth UID (1–128 chars; required on create by PROPOSED_firestore.rules) */
  customerUid?: string;
  /** Verified buyer email from Google ID token (3–254 chars; required on create by PROPOSED_firestore.rules) */
  customerEmail?: string;
  items: WebOrderItem[];
  subtotal: number;
  deliveryCharge: number;
  discount: number;
  total: number;
  payment: WebOrderPayment;
  source: 'web';
  clientHash: string;
  // Admin-managed workflow fields
  paymentStatus?: string;
  adminNote?: string;
  confirmedAt?: number;
  confirmedBy?: string;
  linkedOrderId?: string;
  updatedAt?: number;
  updatedBy?: string;
}

export const DEFAULT_WEB_STORE_SETTINGS: WebStoreSettings = {
  enabled: false,
  cod: {
    enabled: true,
  },
  methods: [],
  banglaQr: {
    enabled: false,
    imageUrl: '',
    caption: '',
  },
  delivery: {
    insideDhaka: 70,
    outsideDhaka: 120,
    freeAbove: null,
  },
  contact: {
    whatsapp: '',
    phone: '',
  },
  notice: '',
  updatedAt: 0,
};

export const DEFAULT_WEB_STORE_VISIBILITY: WebStoreVisibilityConfig = {
  hiddenProductIds: [],
};
