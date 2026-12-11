export type UserRole = 'superadmin' | 'admin' | 'manager' | 'staff' | 'reseller';

export interface PermissionOverrides {
  [key: string]: boolean;
}

export interface Branch {
  id: string;
  name: string;
  address?: string;
  phone?: string;
  active?: boolean;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  phone?: string;
  alternativeMobile?: string;
  photoUrl?: string;
  dob?: string;
  gender?: 'Male' | 'Female' | 'Other' | string;
  nidNumber?: string;
  presentAddress?: string;
  permanentAddress?: string;
  role: UserRole;
  subBrandAccess: string[]; // ['SAT', 'GZ', 'RTX'] etc
  onboardingCompleted?: boolean;
  createdBy?: string;
  active?: boolean;
  createdAt?: number;
  updatedAt?: number;
  
  // Signup Approval Workflow
  status?: 'pending_approval' | 'approved' | 'rejected';
  requestedRole?: 'staff' | 'admin' | 'manager';
  requestedSubBrandAccess?: string[];
  rejectionReason?: string;

  // Employment Info (Confirmed / Assigned)
  employeeId?: string;
  department?: string;
  designation?: string;
  branch?: string;
  joiningDate?: string;
  employmentType?: 'Full-Time' | 'Part-Time' | 'Intern' | 'Contract' | string;

  // Requested Employment Info
  requestedDepartment?: string;
  requestedDesignation?: string;
  requestedBranch?: string;
  requestedJoiningDate?: string;
  requestedEmploymentType?: string;

  // Account Setup
  requirePasswordChange?: boolean;
  permissionOverrides?: PermissionOverrides;

  // Attendance
  attendanceExempt?: boolean;
  currentSessionStatus?: 'checked_in' | 'checked_out';
  currentSessionId?: string | null;
  currentSessionDate?: string | null;

  // Theme Preference
  themePreference?: 'light' | 'dark' | 'system';

  // New Profile & Security Fields
  address?: string;
  twoFactorEnabled?: boolean;
  lastLoginAt?: number;
  sessionsRevokedAt?: number;
  notificationPrefs?: {
    orderUpdates?: boolean;
    lowStockAlerts?: boolean;
    pendingApprovals?: boolean;
    duePaymentReminders?: boolean;
    attendanceReminders?: boolean;
    systemAnnouncements?: boolean;
  };
}

export interface PrivateEmploymentInfo {
  salary: number;
  updatedAt: number;
}

export type PresenceStatus = 'active' | 'idle' | 'locked' | 'checked_out';
export type AttendanceReviewStatus = 'pending_review' | 'approved' | 'edited';

export interface WorkHoursSchedule {
  start: string; // "HH:mm" in Asia/Dhaka, e.g. "10:00"
  end: string; // "HH:mm" in Asia/Dhaka, e.g. "19:00"
  graceMinutes: number; // default 15
}

export interface AttendanceSettings {
  requiredRoles: Array<'admin' | 'manager' | 'staff'>; // default ['admin', 'manager', 'staff']; superadmin & reseller always exempt
  workHours: WorkHoursSchedule;
  perRole?: Partial<Record<'admin' | 'manager' | 'staff', Partial<WorkHoursSchedule>>>;
  idleTimeoutMinutes: number; // default 20
  autoCheckOutAfterIdleMinutes: number; // default 0 (OFF)
}

export interface PresenceRecord {
  userId: string;
  userName?: string;
  role?: string;
  checkedIn: boolean;
  status: PresenceStatus;
  sessionId?: string | null;
  sessionDate?: string | null;
  checkedInAt?: number | null;
  lastSeenAt?: any;
  lastSeenAtMs?: number | null;
  deviceId?: string | null;
  deviceLabel?: string | null;
  activeMinutes?: number;
  idleMinutes?: number;
  clockProbeAt?: any;
  updatedAt?: any;
}

export interface AttendanceCheckOutSummary {
  sessionId: string;
  date: string;
  checkInTime: number;
  checkOutTime: number;
  totalMinutes: number;
  activeMinutes: number;
  idleMinutes: number;
  isAutoIdle?: boolean;
}

export interface AttendanceRecord {
  id: string;
  userId: string;
  userName: string;
  role: string;
  subBrand: string;
  checkInTime: number;
  checkOutTime: number | null;
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  durationMinutes: number | null;
  activeMinutes?: number;
  idleMinutes?: number;
  status?: PresenceStatus;
  isLate?: boolean;
  lateMinutes?: number;
  autoClosed?: boolean;
  estimated?: boolean;
  reviewStatus?: AttendanceReviewStatus;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: number;
  reviewNote?: string;
  checkOutReason?: string;
  deviceId?: string;
  deviceLabel?: string;
  lastSeenAtMs?: number;
  serverCheckInAt?: any;
  serverCheckOutAt?: any;
  checkedInBy?: string;
  checkedOutBy?: string;
  isManualEntry?: boolean;
}

export interface ProductPreOrderReservation {
  preOrderId: string;
  preOrderNumber: string;
  itemId?: string;
  variantId: string;
  qty: number;
  receivedAt: number;
}

export interface Variant {
  id: string;
  color: string;
  model: string;
  variantNote?: string;
  variantSku?: string;
  costPrice?: number;
  sellingPrice?: number;
  sameAsProductPrice?: boolean;
  reorderThreshold?: number;
  inactive?: boolean;
  stock: number;
  reservedQty?: number;
  reservedForPreOrders?: ProductPreOrderReservation[];
  barcodeValue?: string;
}

export interface ProductSubmitterInfo {
  uid: string;
  name: string;
  role?: UserRole | string;
  photoUrl?: string;
}

export interface ProductEditChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface ProductEditHistoryEntry {
  id: string;
  editedByUid: string;
  editedByName: string;
  editedByRole: string;
  editedAt: number;
  action: 'created' | 'edited' | 'approved' | 'rejected' | 'resubmitted';
  note?: string;
  changes: ProductEditChange[];
}

export interface Product {
  id: string;
  name: string;
  sku: string;
  description?: string;
  notes?: string;
  category: string; // for backward compatibility/displays
  mainCategory?: string; // name/id of 3-level main category
  subCategory?: string; // name/id of 3-level sub category
  childCategory?: string; // name/id of 3-level child category
  brand: string;
  subBrand: string; // Selling Sub-Brand ID (e.g. 'GZ', 'RTX', or dynamic brand code; legacy 'SAT' supported read-only)
  subBrandId?: string;
  costPrice: number;
  sellingPrice: number;
  discountPrice?: number;
  reorderThreshold: number;
  images: string[]; // Storage download URLs, Cloudinary URLs, or compact Data URLs
  imageUrls?: string[];
  imageThumbs?: string[];
  imagePublicIds?: string[];
  variants: Variant[];
  totalStock?: number;
  reservedQty?: number;
  reservedForPreOrders?: ProductPreOrderReservation[];
  archived: boolean;
  createdAt: number;
  barcodeValue?: string;
  status?: 'pending_review' | 'approved' | 'rejected';
  stockStatus?: 'in_stock' | 'low_stock' | 'out_of_stock';
  rejectionReason?: string;
  deletionStatus?: 'pending_approval' | null;
  deletionRequestedBy?: string;
  deletionRequestedAt?: number;
  createdById?: string;
  createdBy?: string;
  submittedBy?: ProductSubmitterInfo;
  submittedAt?: number;
  approvedBy?: ProductSubmitterInfo;
  approvedAt?: number;
  rejectedBy?: ProductSubmitterInfo;
  rejectedAt?: number;
  editHistory?: ProductEditHistoryEntry[];
}

export type StockLogType = 'in' | 'out' | 'adjustment' | 'sale' | 'cancellation_restock' | 'return_restock';

export interface StockLog {
  id: string;
  productId: string;
  productName: string;
  type: StockLogType;
  qty: number; // positive/negative change
  reason: string; // Sale, Damage, Return, Gift/Sample, Supplier Purchase, Adjustment, Opening Stock
  userId: string;
  userName: string;
  timestamp: number;
  beforeQty: number;
  afterQty: number;
  refNo?: string;
  supplierName?: string;
  orderId?: string;
  preOrderId?: string;
  variantId?: string;
  purchasePrice?: number;
}

export interface Category {
  id: string;
  name: string;
  level: 'main' | 'sub' | 'child';
  parentId: string | null;
}

export interface Brand {
  id: string;
  name: string;
  logoUrl?: string;
  associatedSubBrands?: string[];
  associatedCategories?: string[];
  createdAt?: number;
}

export interface ProductColor {
  id: string;
  name: string;
  hexCode?: string;
}

export interface ProductModel {
  id: string;
  name: string;
}

export interface SubBrandSocialLinks {
  facebook?: string;
  instagram?: string;
  tiktok?: string;
  youtube?: string;
}

export interface SubBrand {
  id: string; // Uppercase short code / Firestore doc ID, e.g. 'GZ', 'RTX', 'NOVA'
  name: string;
  shortCode: string;
  invoicePrefix: string; // e.g. 'GZ-INV'
  skuPrefix?: string; // e.g. 'GZ'
  logoUrl?: string;
  accentColor: string; // Hex color ONLY (#RRGGBB) for html2canvas/PDF safety
  phone?: string;
  whatsapp?: string;
  email?: string;
  address?: string;
  website?: string;
  socialLinks?: SubBrandSocialLinks;
  tagline?: string;
  invoiceTerms?: string;
  invoiceFooterNote?: string;
  warrantyPolicyText?: string;
  active: boolean;
  isSellingBrand: boolean; // Always true for selling sub-brands; false for parent
  sortOrder?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SubBrandDetails {
  companyName?: string;
  address?: string;
  phone?: string;
  whatsapp?: string;
  email?: string;
  website?: string;
  socialLinks?: SubBrandSocialLinks;
  logoUrl?: string;
  accentColor?: string;
  invoiceTerms?: string;
  invoiceFooterNote?: string;
  warrantyPolicyText?: string;
  tagline?: string;
}

export interface TrackingShareTemplates {
  en?: string;
  bn?: string;
}

export type ImageHostingProvider = 'cloudinary' | 'firebase';

export interface ImageHostingSettings {
  provider: ImageHostingProvider;
  cloudName: string;
  uploadPreset: string;
  updatedAt?: number;
  updatedBy?: string;
}

export interface CompanySettings {
  companyName: string;
  legalName?: string;
  isParent?: boolean; // true for Sky Automation Tech (importer / parent company)
  isSellingBrand?: boolean; // false for Sky Automation Tech
  parentCreditLine?: string; // e.g. "A concern of Sky Automation Tech"
  showParentCreditLine?: boolean;
  subBrandsSeeded?: boolean;
  logoUrl?: string;
  address?: string;
  phone?: string;
  email?: string;
  invoiceTerms?: string;
  footerTagline?: string;
  paymentMethodsInfo?: {
    bkashNagad?: string;
    bankInfo?: string;
    whatsappContact?: string;
  };
  prefixes: Record<string, string>;
  subBrandDetails?: Record<string, SubBrandDetails>;
  subBrands?: string[];
  onboarded: boolean;

  // Phase 3 Configurable Options
  defaultReorderThreshold?: number;
  notificationPreferences?: {
    lowStockAlerts?: boolean;
    orderStatusAlerts?: boolean;
    duePaymentAlerts?: boolean;
    pendingApprovalAlerts?: boolean;
  };
  agingThresholds?: {
    bucket1MaxDays?: number; // e.g. 15
    bucket2MaxDays?: number; // e.g. 30
  };
  defaultReportDateRange?: 'today' | 'this_week' | 'this_month' | 'last_month' | 'this_year';
  /** Configurable business week start day (0=Sunday .. 6=Saturday; default 6 = Saturday) */
  weekStartDay?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  supplierTermsNote?: string;
  emailJsConfig?: {
    serviceId?: string;
    templateId?: string;
    publicKey?: string;
    recipientEmail?: string;
  };

  // Image Hosting Integration (public unsigned config only — NO secrets)
  imageHosting?: ImageHostingSettings;

  // Strict Attendance & Shift Enforcement
  attendance?: AttendanceSettings;

  // Part 5: Customer Public Tracking Portal Settings
  publicAppUrl?: string; // e.g. https://sat-erp.vercel.app
  trackingAutoExpiryEnabled?: boolean;
  trackingAutoExpiryDays?: number; // default: 90
  defaultShowCourierTracking?: boolean;
  showDeliveryAddressOnTracking?: boolean; // default: true
  showMaskedPhoneOnTracking?: boolean; // default: true
  trackingShareTemplates?: TrackingShareTemplates;
}

export interface Supplier {
  id: string;
  supplierCode?: string; // e.g. "SUP-0001"
  name: string;
  companyName?: string;
  contactPerson?: string;
  phone: string;
  email?: string;
  address?: string;
  supplierType?: 'Manufacturer' | 'Distributor' | 'Wholesaler' | 'Local Market' | 'Importer' | 'Other' | string;
  productCategory?: string | string[];
  paymentMethod?: 'Cash' | 'bKash' | 'Nagad' | 'Bank Transfer' | 'Multiple' | string;
  openingBalance?: number;
  currentBalance?: number;
  creditLimit?: number;
  creditDays?: number;
  bankInfo?: {
    bankName?: string;
    accountNumber?: string;
    accountName?: string;
    branch?: string;
  };
  status?: 'active' | 'inactive';
  notes?: string;
  logoUrl?: string;
  documentUrls?: string[];
  subBrand?: string;
  // Optional China / Pre-Order Supplier metadata
  isChinaSupplier?: boolean;
  whatsapp?: string;
  wechatId?: string;
  city?: string;
  country?: string;
  platform?: '1688' | 'Taobao' | 'AliExpress' | 'Alibaba' | 'Direct factory' | 'Agent' | 'Other' | string;
  shopUrl?: string;
  totalPurchases: number;
  totalPaid: number;
  outstandingDue: number;
  createdAt: number;
  createdBy?: string;
}

export interface SupplierPayment {
  id: string;
  supplierId: string;
  amount: number;
  paymentMethod: 'Cash' | 'bKash' | 'Nagad' | 'Bank Transfer';
  referenceNo?: string;
  notes?: string;
  date: string; // YYYY-MM-DD
  recordedBy: string;
  createdAt: number;
}

export type NotificationType =
  | 'low_stock'
  | 'order_status'
  | 'due_payment'
  | 'pending_approval'
  | 'product_review'
  | 'attendance_late'
  | 'attendance_missed_checkout'
  | 'attendance_review'
  | 'monthly_report_ready';

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  targetScreen?: string; // 'products' | 'orders' | 'due_payments' | 'users' | 'suppliers'
  targetId?: string;
  subAction?: string;
  subBrand?: string;
  targetUserId?: string;
  forRoles?: string[];
  rejectionReason?: string;
  createdAt: number;
  read: boolean;
  readBy?: string[];
  dismissedBy?: string[];
}

export interface Customer {
  id: string;
  customerId?: string;
  name: string;
  phone: string;
  whatsapp?: string;
  address?: string;
  subBrand?: string;
  brandIds?: string[]; // Global customer record tagged with every selling brand they bought/ordered from
  notes?: string;
  totalOrders: number;
  lifetimeValue: number;
  createdAt: number;
}

export type SalesChannel = 'Facebook' | 'TikTok' | 'Instagram' | 'Daraz' | 'CartUp' | 'Packly' | 'Direct/WhatsApp';
export type CourierName = 'Steadfast (Outside Dhaka)' | 'CarryBee (Inside Dhaka)' | 'Paperfly' | 'Hand to Hand' | string;
export type PaymentMethod = 'Cash' | 'bKash' | 'Nagad' | 'Bank Transfer';
export type PaymentStatus = 'Paid' | 'Due' | 'Partial';
export type OrderStatus = 'Pending' | 'Confirmed' | 'Packed' | 'Shipped' | 'Delivered' | 'Returned/Cancelled';

export interface OrderItem {
  productId: string;
  variantId: string;
  productName: string;
  variantLabel: string;
  variantSku?: string;
  qty: number;
  unitPrice: number;
  costPrice?: number; // Cost/landed cost snapshot per unit at time of sale (used for exact COGS & profit)
}

export interface OrderStatusHistory {
  status: OrderStatus;
  timestamp: number;
  changedBy: string;
}

export interface OrderPaymentHistory {
  id?: string;
  amount: number;
  method: string;
  referenceNo?: string;
  date: number;
  recordedBy: string;
  label?: string;
  isPreOrderAdvance?: boolean;
  preOrderPaymentId?: string;
}

export type OrderCourierSettlementStatus =
  | 'with_courier'
  | 'delivered_unsettled'
  | 'settled'
  | 'returned'
  | 'disputed';

export interface Order {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  subBrand: string;
  subBrandId?: string;
  salesChannel: SalesChannel;
  items: OrderItem[];
  discountAmount?: number;
  shippingCharge?: number;
  totalAmount: number;
  courier: CourierName;
  courierTrackingNumber?: string;
  deliveryType?: FinCourierDeliveryType;
  courierId?: string;
  deliveryChargeBilled?: number;
  courierFeeActual?: number;
  courierFeePaid?: number;
  courierFeePaidAccountId?: string;
  returnCourierCost?: number;
  returnCourierCostAccountId?: string;
  courierSettlementStatus?: OrderCourierSettlementStatus;
  courierSettledAt?: number;
  courierSettledDate?: string;
  courierExpectedRemit?: number;
  courierActualReceived?: number;
  courierShortfallAmount?: number;
  courierExcessAmount?: number;
  courierSettlementLedgerId?: string;
  courierSettlementBatchId?: string;
  courierSettlementRef?: string;
  courierSettlementAccountId?: string;
  courierDisputeResolvedAt?: number;
  courierDisputeResolution?: 'received_later' | 'written_off';
  courierDisputeReason?: string;
  courierReturnOutcome?: string;
  courierReturnAt?: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  amountPaid: number;
  amountDue: number;
  status: OrderStatus;
  statusHistory: OrderStatusHistory[];
  deliveryAddress: string;
  notes?: string;
  createdBy: string;
  createdAt: number;
  invoiceId?: string;
  paymentHistory?: OrderPaymentHistory[];
  source?: 'regular' | 'pre_order' | string;
  preOrderId?: string;
  preOrderNumber?: string;
  stockDeductedOnConvert?: boolean;
}

export interface Invoice {
  id: string;
  orderId: string;
  invoiceNumber: string;
  subBrand: string;
  subBrandId?: string;
  subBrandPrefix: string;
  customerId?: string;
  customerName: string;
  customerPhone: string;
  items: OrderItem[];
  discountAmount?: number;
  shippingCharge?: number;
  totalAmount: number;
  amountPaid: number;
  amountDue: number;
  paymentStatus: PaymentStatus;
  courier: CourierName;
  courierTrackingNumber?: string;
  generatedAt: number;
  generatedBy: string;
  voided: boolean;
  voidedReason?: string;
  voidedBy?: string;
  voidedAt?: number;
  source?: 'regular' | 'pre_order' | string;
  preOrderId?: string;
  preOrderNumber?: string;
}

export type ExpenseCategory = 
  | 'Product Purchase'
  | 'Supplier Delivery/Transport'
  | 'Packaging'
  | 'Warehouse/Rent'
  | 'Electricity'
  | 'Internet'
  | 'Mobile/Phone Bill'
  | 'Staff Salary'
  | 'Courier/Delivery Expense'
  | 'Facebook/Instagram Ads'
  | 'Marketing/Design'
  | 'Software/Subscription'
  | 'Equipment/Repair'
  | 'Bank/MFS Charge'
  | 'Supplier Payment'
  | 'Customer Refund'
  | 'Other Expense'
  | 'Rent'
  | 'Salary'
  | 'Utility Bill'
  | 'Marketing'
  | 'Courier/Delivery Charge'
  | 'Office Supplies'
  | 'Maintenance'
  | 'Import / Shipping'
  | 'Other';

export type ExpensePaymentMethod = 'Cash' | 'bKash' | 'Nagad' | 'Rocket' | 'Bank' | 'Upay' | 'Other';

export interface Expense {
  id: string;
  expenseId?: string; // e.g. "EXP-20260815-4921"
  category: ExpenseCategory;
  amount: number;
  date: string; // YYYY-MM-DD
  time?: string; // e.g. "04:30 PM"
  paymentMethod?: ExpensePaymentMethod;
  supplierName?: string; // Supplier / Vendor Name (Optional)
  reference?: string; // Reference / Transaction ID
  invoiceNo?: string; // Invoice / Reference No (Optional)
  subBrand?: string;
  subBrandId?: string;
  notes?: string;
  receiptUrl?: string;
  createdBy?: string;
  addedBy?: string;
  createdAt: number;
}

export type IncomeCategory = 
  | 'Product Sale'
  | 'Delivery/Courier Income'
  | 'Digital Service / Top-up'
  | 'Other Income'
  | 'Customer Refund Received'
  | 'Other Business Income';

export type IncomePaymentMethod = 'Cash' | 'bKash' | 'Nagad' | 'Rocket' | 'Bank' | 'Other';

export interface Income {
  id: string;
  incomeId: string; // e.g. "INC-20260815-9481"
  category: IncomeCategory;
  amount: number;
  date: string; // YYYY-MM-DD
  time?: string; // e.g. "04:30 PM"
  paymentMethod: IncomePaymentMethod;
  customerName?: string;
  invoiceNo?: string;
  reference?: string; // Reference / Transaction ID
  notes?: string;
  subBrand?: string;
  subBrandId?: string;
  addedBy: string;
  createdAt: number;
  source: 'manual' | 'order_sale';
  orderId?: string;
  receiptUrl?: string;
}

export interface AuditLog {
  id: string;
  action:
    | 'CREATE'
    | 'UPDATE'
    | 'DELETE'
    | 'PRICE_CHANGE'
    | 'STOCK_ADJUSTMENT'
    | 'STATUS_CHANGE'
    | 'ATTENDANCE_CHECK_IN'
    | 'ATTENDANCE_CHECK_OUT'
    | 'ATTENDANCE_MISSED_CLOSE'
    | 'ATTENDANCE_AUTO_CLOSE'
    | 'ATTENDANCE_REVIEW';
  targetType:
    | 'Product'
    | 'Order'
    | 'Customer'
    | 'Supplier'
    | 'User'
    | 'Expense'
    | 'Income'
    | 'Attendance'
    | 'Accounting'
    | 'MonthlyClosing';
  targetId: string;
  targetName: string;
  details: string;
  userId: string;
  userName: string;
  userRole: string;
  timestamp: number;
}

// ==========================================
// ACCOUNTING & FINANCIAL EQUITY INTERFACES
// ==========================================

export interface InvestmentEntry {
  id: string;
  title?: string;
  amount: number;
  date: string;
  note?: string;
  subBrand?: string;
  subBrandId?: string;
  createdBy?: string;
  createdAt: number;
  isLocked?: boolean;
  source?: string;
}

export interface CompanyPurchase {
  id: string;
  title: string;
  category: string;
  amount: number;
  date: string;
  paidVia: string;
  supplier?: string;
  invoiceNo?: string;
  note?: string;
  createdAt: number;
  subBrand?: string;
  subBrandId?: string;
}

export interface CompanyLoss {
  id: string;
  title: string;
  reason: 'Product Damage' | 'Courier Return Loss' | 'Theft/Missing' | 'Bad Debt' | 'Depreciation' | 'System Error' | 'Other' | string;
  amount: number;
  date: string;
  paymentMethod?: string;
  note?: string;
  recordedBy?: string;
  createdAt: number;
  subBrand?: string;
  subBrandId?: string;
}

export interface CashBalanceSettings {
  openingBalance: number;
  lastReconciledAmount?: number;
  lastReconciledAt?: number;
  reconciledBy?: string;
  updatedAt: number;
}

export interface AccountingBaselineSettings {
  baselineCash: number;
  baselineInvestment: number;
  baselineInvestmentMigrated?: boolean;
  cutoffDate: string;
  cutoffTimestamp: number;
  note?: string;
  updatedAt: number;
  updatedBy?: string;
}

export interface CashTransaction {
  id: string;
  type: 'cash_in' | 'cash_out' | 'deposit' | 'withdrawal' | 'adjustment';
  amount: number;
  reason: string;
  date: string;
  timestamp: number;
  note?: string;
  recordedBy?: string;
  subBrand?: string;
}


export interface CashReconciliation {
  id: string;
  systemBalance: number;
  physicalCount: number;
  discrepancy: number;
  notes?: string;
  date: string;
  reconciledBy: string;
  createdAt: number;
}

export interface OtherReceivable {
  id: string;
  borrowerName: string;
  phone?: string;
  type: 'Loan Given' | 'Advance Salary' | 'Security Deposit' | 'Supplier Advance' | 'Other';
  amount: number;
  paidDate: string;
  expectedReturnDate?: string;
  status: 'Pending' | 'Partially Recovered' | 'Recovered' | 'Written Off';
  recoveredAmount: number;
  notes?: string;
  subBrand?: string;
  subBrandId?: string;
  createdAt: number;
}

export interface PaymentPlatformLedger {
  id: string;
  platform: 'bKash Merchant' | 'Nagad Merchant' | 'Rocket' | 'Bank Account' | 'Cash Drawer' | 'POS Card' | string;
  accountNo?: string;
  currentBalance: number;
  pendingSettlement?: number;
  feePercentage?: number;
  lastUpdated: number;
  notes?: string;
  subBrand?: string;
  subBrandId?: string;
  createdAt: number;
}

export interface ImportShippingCost {
  id: string;
  batchOrShipmentNo: string;
  trackingNo?: string;
  carrierOrAgent: string;
  freightCost: number;
  customsTaxCost: number;
  handlingOrClearingCost: number;
  totalCost: number;
  currency?: string;
  exchangeRate?: number;
  shipmentDate: string;
  status: 'In Transit' | 'Customs Cleared' | 'Received' | 'Paid';
  notes?: string;
  subBrand?: string;
  subBrandId?: string;
  createdAt: number;
}

export type AccountCategory = 'Asset' | 'Liability' | 'Equity' | 'Revenue' | 'Expense';

export interface ChartOfAccount {
  id: string;
  code: string;
  name: string;
  category: AccountCategory;
  subType: string;
  description?: string;
  isSystem?: boolean;
  balance: number;
}

export type VoucherType = 'Receipt' | 'Payment' | 'Journal' | 'Contra' | 'Sales' | 'Purchase';

export interface VoucherEntry {
  accountId: string;
  accountName: string;
  debit: number;
  credit: number;
  narration?: string;
}

export interface AccountingVoucher {
  id: string;
  voucherNo: string;
  voucherType: VoucherType;
  date: string;
  reference?: string;
  entries: VoucherEntry[];
  totalAmount: number;
  notes?: string;
  subBrand?: string;
  createdBy: string;
  createdAt: number;
}

// Accounting & Financial reporting type aliases
export type Investment = InvestmentEntry;
export type PaymentPlatformEntry = PaymentPlatformLedger & { type?: string; amount?: number };
export type ImportShippingRecord = ImportShippingCost & { amount?: number };
export interface StockPurchaseRecord {
  id: string;
  amount: number;
  date?: string;
  supplierId?: string;
  supplierName?: string;
  notes?: string;
  createdAt?: number;
}

// ==========================================
// PRE-ORDER MANAGEMENT SYSTEM TYPES (PART 1 FOUNDATION)
// ==========================================

export type PreOrderPermissionKey =
  | 'preOrderView'
  | 'preOrderCreate'
  | 'preOrderEdit'
  | 'preOrderUpdateStatus'
  | 'preOrderCollectPayment'
  | 'preOrderVerifyPayment'
  | 'preOrderRefund'
  | 'preOrderReceiveStock'
  | 'preOrderConvertSale'
  | 'preOrderManageTracking'
  | 'preOrderSupplier'
  | 'preOrderReports'
  | 'preOrderViewProfit';

export type LegacyRolePermissionKey =
  | 'addProduct'
  | 'editProduct'
  | 'deleteProduct'
  | 'manageCategories'
  | 'stockIn'
  | 'stockOut'
  | 'stockAdjustment'
  | 'manageOrders'
  | 'voidInvoice'
  | 'viewProductCost'
  /** @deprecated Removed with old Finance section; preserved in user permission schemas for backward compatibility. */
  | 'viewFinanceSummary';

export type FinPermissionKey = 'finView' | 'finManage';

export type AppPermissionKey = LegacyRolePermissionKey | PreOrderPermissionKey | FinPermissionKey;

export type RolePermissionSet = Record<AppPermissionKey, boolean>;

export type RolePermissionsMap = {
  superadmin?: Partial<RolePermissionSet>;
  admin: Partial<RolePermissionSet>;
  manager?: Partial<RolePermissionSet>;
  staff: Partial<RolePermissionSet>;
  [role: string]: Partial<RolePermissionSet> | undefined;
};

export type PreOrderStatus =
  | 'Advance Received'
  | 'Order Confirmed'
  | 'Ordered from China'
  | 'China Warehouse'
  | 'International Shipment'
  | 'Customs Clearance'
  | 'Arrived in Bangladesh'
  | 'Received in Stock'
  | 'Ready for Delivery'
  | 'Out for Delivery'
  | 'Delivered'
  | 'Cancelled'
  | 'Refunded';

export type PreOrderPaymentType = 'advance' | 'installment' | 'additional' | 'refund' | 'reversal';
export type PreOrderPaymentStatus = 'pending' | 'verified' | 'rejected';
export type PreOrderPaymentMethod = 'Cash' | 'bKash' | 'Nagad' | 'Rocket' | 'Bank Transfer' | 'Card' | string;

export type PreOrderPaymentState = 'unpaid' | 'partially_paid' | 'fully_paid' | 'refunded';

export interface PreOrderItem {
  itemId: string;
  linkedProductId?: string;
  linkedVariantId?: string;
  productName: string;
  imageUrl?: string;
  thumbUrl?: string;
  imageUrls?: string[];
  category?: string;
  sku?: string;
  model?: string;
  variant?: string;
  color?: string;
  productUrl?: string;
  productSpecs?: string;
  qty: number;
  chinaUnitCost?: number; // Transient form input only — NEVER persisted on preOrders/{id}; stored in preOrders/{id}/private/cost
  sellingUnitPrice: number;
  lineTotal: number;
  receivedQty?: number;
  damagedQty?: number;
  deliveredQty?: number;
  convertedQty?: number;
  unitLandedCost?: number;
  landedCostTotal?: number;
  status?: 'pending' | 'received' | 'converted' | 'cancelled' | PreOrderStatus;
  notes?: string;
}

export interface PreOrder {
  id: string;
  preOrderNumber: string; // e.g. "PO-0001"
  subBrand: string;
  subBrandId?: string;
  customerId?: string;
  customerCode?: string; // e.g. "CUS-0001"
  customerName: string;
  customerPhone: string;
  customerWhatsapp?: string;
  customerAddress: string;
  salesChannel?: SalesChannel | string;

  // Product / Item details (Supports MULTIPLE products & variants via items)
  items: PreOrderItem[];
  itemCount?: number;
  totalQty?: number;
  searchKeywords?: string[];

  // Backward compatibility legacy single fields (derived or mapped)
  productName: string;
  category?: string;
  sku?: string;
  model?: string;
  variant?: string;
  color?: string;
  productUrl?: string;
  productSpecs?: string;
  productImage?: string;
  productThumb?: string;
  linkedProductId?: string;
  linkedVariantId?: string;
  qty: number;

  // Customer-facing financials (non-sensitive cost fields live in preOrders/{id}/private/cost)
  sellingUnitPrice: number;
  subtotal: number;
  deliveryCharge: number;
  discount: number;
  totalAmount: number;
  advancePaid: number; // Sum of verified non-refund collections minus reversals
  pendingAmount?: number; // Sum of pending non-refund payments awaiting verification
  refundedAmount: number; // Sum of verified refunds minus refund reversals
  dueAmount: number; // totalAmount - advancePaid + refundedAmount
  paymentCount?: number; // Non-rejected payment ledger entries count
  paymentState?: PreOrderPaymentState;

  // Workflow & Operations
  status: PreOrderStatus;
  orderDate?: string; // YYYY-MM-DD
  supplierId?: string;
  supplierName?: string;
  supplierOrderRef?: string;
  chinaOrderDate?: string;
  shippingMethod?: 'Air' | 'Sea' | 'Express courier' | string;
  freightForwarder?: string;
  forwarderContact?: string;
  courier?: string;
  trackingNumber?: string;
  carrierTrackingUrl?: string;
  trackingToken?: string;
  trackingTokenId?: string;
  trackingEnabled?: boolean;
  trackingCreatedAt?: number;
  trackingCreatedBy?: string;
  trackingLastRegeneratedAt?: number;
  showCourierTrackingToCustomer?: boolean;
  trackingHistory?: PreOrderTrackingHistoryItem[];
  shippedFromChinaAt?: string;
  estimatedDeliveryDate?: string;
  previousEstimatedArrivalDate?: string;
  arrivedBdAt?: string;
  customsStatus?: 'Not started' | 'In progress' | 'Cleared' | 'Held/Issue' | string;
  customsClearanceDate?: string;
  isDelayed?: boolean;

  // Conversion & Stock flags
  stockReceived?: boolean;
  stockReceivedAt?: number;
  stockReceivedQty?: number;
  damagedQty?: number;
  stockReturnedToSupplierQty?: number;
  landedCostTotal?: number;
  unitLandedCost?: number;
  convertedOrderId?: string;
  convertedSaleId?: string;
  convertedInvoiceId?: string;
  convertedInvoiceNumber?: string;
  convertedAt?: number;

  // Cancellation metadata
  isCancelled?: boolean;
  cancellationReason?: string;
  cancelledAt?: number;
  cancelledBy?: string;
  cancellation?: PreOrderCancellationSummary;

  // Idempotency & Audit
  idempotencyKey?: string;
  notes?: string; // Customer-visible order note
  createdBy: string;
  createdByName: string;
  createdAt: number;
  updatedAt: number;
  updatedBy?: string;
}

/**
 * Restricted cost/profit/shipping-expense/internal note subdocument stored at `preOrders/{id}/private/cost`.
 * Read/write restricted exclusively to roles holding `preOrderSupplier` or `preOrderViewProfit`.
 */
export interface PreOrderShippingExpensesBreakdown {
  internationalFreight: number;
  customsDuty: number;
  localTransport: number;
  handlingOther: number;
  paymentMethod?: 'Cash' | 'bKash' | 'Nagad' | 'Rocket' | 'Bank' | 'Card' | string;
  shippingExpenseSeq?: number;
  freightReceiptUrl?: string;
  customsReceiptUrl?: string;
  localReceiptUrl?: string;
  handlingReceiptUrl?: string;
}

export interface PreOrderPrivateItemCost {
  itemId: string;
  chinaUnitCost: number;
  supplierUnitCost?: number;
  lineChinaTotal?: number;
  shippingAllocated?: number;
  unitLandedCost?: number;
  landedCostTotal?: number;
}

export interface PreOrderPrivateCost {
  preOrderId: string;
  chinaUnitCost: number;
  itemCosts?: PreOrderPrivateItemCost[];
  shippingCost: number; // Estimated shipping cost
  actualShippingCost?: number; // Sum of shippingExpenses breakdown
  shippingExpenses?: PreOrderShippingExpensesBreakdown;
  supplierUnitCost?: number;
  expectedProfit: number;
  internalNotes?: string;
  supplierOrderRef?: string;
  updatedAt: number;
  updatedBy: string;
}

export interface PreOrderPayment {
  id: string;
  preOrderId: string;
  preOrderNumber: string;
  subBrand?: string;
  subBrandId?: string;
  customerName?: string;
  customerPhone?: string;
  type: PreOrderPaymentType;
  amount: number;
  method: PreOrderPaymentMethod;
  referenceNo?: string;
  receiptUrl?: string;
  receivedAt?: number;
  note?: string;
  status: PreOrderPaymentStatus;
  idempotencyKey: string;
  recordedBy: string;
  recordedByName: string;
  createdAt: number;
  verifiedBy?: string;
  verifiedByName?: string;
  verifiedAt?: number;
  rejectionReason?: string;
  reversesPaymentId?: string;
  reversedPaymentType?: PreOrderPaymentType;
  reversalReason?: string;
  duplicateOverrideReason?: string;
  verifyNote?: string;
  selfVerified?: boolean;
  txnLockId?: string;
}

export interface PaymentTxnLock {
  id: string; // e.g. BKASH_DKJ2OQN004
  method: PreOrderPaymentMethod | string;
  normalizedMethod: string;
  normalizedReferenceNo: string;
  referenceNo: string;
  source: 'pre_order' | 'order' | 'invoice';
  preOrderId?: string;
  preOrderNumber?: string;
  orderId?: string;
  invoiceNumber?: string;
  paymentId: string;
  amount: number;
  status: 'pending' | 'verified';
  createdBy: string;
  createdByName?: string;
  createdAt: number;
  verifiedBy?: string;
  verifiedByName?: string;
  verifiedAt?: number;
}

export interface PreOrderStatusHistory {
  id: string;
  preOrderId: string;
  fromStatus: PreOrderStatus | null;
  toStatus: PreOrderStatus;
  note?: string;
  publicMessage?: string;
  notifyCustomer?: boolean;
  isBackwardMove?: boolean;
  overrideReason?: string;
  changedBy: string;
  changedByName: string;
  timestamp: number;
}

export type PreOrderShippingMethod = 'Air' | 'Sea' | 'Express courier';
export type PreOrderCustomsStatus = 'Not started' | 'In progress' | 'Cleared' | 'Held/Issue';

export interface PreOrderShipment {
  preOrderId: string;
  supplierOrderRef?: string;
  chinaOrderDate?: string; // YYYY-MM-DD
  shippingMethod?: PreOrderShippingMethod | string;
  chinaCourier?: string;
  chinaTrackingNo?: string;
  freightForwarder?: string;
  forwarderContact?: string;
  bdCourier?: string;
  bdTrackingNo?: string;
  trackingNumber?: string;
  carrierTrackingUrl?: string;
  shippedFromChinaAt?: string; // YYYY-MM-DD
  estimatedArrivalDate?: string; // YYYY-MM-DD
  previousEstimatedArrivalDate?: string; // YYYY-MM-DD
  isDelayed?: boolean;
  arrivedBdAt?: string; // YYYY-MM-DD
  customsStatus?: PreOrderCustomsStatus | string;
  customsClearanceDate?: string; // YYYY-MM-DD
  notes?: string;
  updatedBy: string;
  updatedAt: number;
}

export type PreOrderShipmentDocType =
  | 'invoice'
  | 'packing_list'
  | 'bill_of_lading'
  | 'customs_papers'
  | 'photo'
  | 'other';

export interface PreOrderShipmentDoc {
  id: string;
  preOrderId: string;
  preOrderNumber?: string;
  docType: PreOrderShipmentDocType | string;
  fileName: string;
  fileUrl: string;
  storagePath?: string;
  contentType?: string;
  fileSize?: number;
  note?: string;
  uploadedBy: string;
  uploadedByName: string;
  uploadedAt: number;
  isDeleted?: boolean;
  deletedBy?: string;
  deletedByName?: string;
  deletedAt?: number;
  deleteReason?: string;
}

export interface PreOrderShipmentEvent {
  id: string;
  preOrderId: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  timestamp: number;
  staffId: string;
  staffName: string;
  text: string;
  showToCustomer: boolean;
  publicMessage?: string;
  source?: 'auto' | 'manual';
  eventType?: 'shipment_update' | 'customer_message_prepared';
}

export interface PreOrderSupplierPaymentAllocation {
  preOrderId: string;
  preOrderNumber: string;
  amountBdt: number;
}

export interface PreOrderSupplierPayment {
  id: string;
  type?: 'payment' | 'reversal';
  preOrderId: string; // First allocated order ID or 'MULTI'
  preOrderNumber: string; // Comma summary or single PO number
  preOrderIds?: string[]; // All linked order IDs for Firestore array-contains queries
  allocations?: PreOrderSupplierPaymentAllocation[];
  supplierId: string;
  supplierName: string;
  amount: number;
  currency: 'BDT' | 'RMB' | 'USD' | string;
  exchangeRate?: number;
  amountBdt: number;
  method: string;
  referenceNo?: string;
  receiptUrl?: string;
  note?: string;
  category?: 'Pre-Order Supplier Payment' | string;
  idempotencyKey: string;
  date: string; // YYYY-MM-DD
  recordedBy: string;
  recordedByName: string;
  createdAt: number;
  reversesPaymentId?: string;
  reversalReason?: string;
}

export interface PreOrderTrackingHistoryItem {
  action: 'created' | 'regenerated' | 'disabled' | 'enabled' | 'expired';
  timestamp: number;
  actorId: string;
  actorName: string;
  reason?: string;
}

export interface PublicTrackingTimelineItem {
  status: PreOrderStatus;
  timestamp: number;
  publicMessage?: string;
}

export interface PublicTrackingShipmentEvent {
  date: string;
  time?: string;
  timestamp: number;
  message: string;
}

export interface PublicTrackingPaymentItem {
  date: number; // verified or received timestamp (ms)
  amount: number;
  type: 'advance' | 'installment' | 'additional' | 'refund';
  method: string;
}

export interface PublicTrackingSupportContact {
  phone?: string;
  whatsapp?: string;
  email?: string;
}

export interface PublicTrackingItem {
  itemId: string;
  productName: string;
  productImageUrl?: string;
  productThumbUrl?: string;
  variant?: string;
  color?: string;
  model?: string;
  qty: number;
  sellingUnitPrice: number;
  lineTotal: number;
  receivedQty?: number;
}

/**
 * STRICT WHITELIST-ONLY schema stored at `publicTracking/{token}`.
 * Never store full phone, email, customerId, preOrderId, supplierId/name,
 * China cost, profit, internal notes, receipt URLs, transaction reference IDs, or staff names.
 */
export interface PublicTrackingRecord {
  enabled: boolean;
  preOrderNo?: string; // Shown as "Order ID"
  subBrand?: string;
  brandName?: string;
  brandLogoUrl?: string;
  accentColor?: string;
  parentCreditLine?: string;
  showParentCreditLine?: boolean;
  warrantyPolicyText?: string;
  productName?: string;
  productImageUrl?: string;
  productThumbUrl?: string;
  variant?: string;
  color?: string;
  model?: string;
  qty?: number;
  items?: PublicTrackingItem[];
  status?: PreOrderStatus;
  statusHistory?: PublicTrackingTimelineItem[];
  shipmentEvents?: PublicTrackingShipmentEvent[];
  estimatedArrivalDate?: string;
  totalAmount?: number;
  advancePaid?: number; // Verified only
  dueAmount?: number;
  refundedAmount?: number;
  paymentHistory?: PublicTrackingPaymentItem[]; // Verified entries only
  publicNote?: string;
  supportContact?: PublicTrackingSupportContact;
  customerName?: string; // Full customer name for greeting & delivery details card
  customerFirstName?: string; // Legacy compatibility
  phoneMasked?: string; // Masked phone (e.g. 018*****495) when enabled in Company Settings
  deliveryAddress?: string; // Delivery address when enabled in Company Settings
  courier?: string; // Included ONLY when showCourierTrackingToCustomer === true
  trackingNumber?: string; // Included ONLY when showCourierTrackingToCustomer === true
  carrierTrackingUrl?: string; // Included ONLY when showCourierTrackingToCustomer === true
  updatedAt: number;
}

export type PreOrderAuditAction =
  | 'PREORDER_CREATED'
  | 'PREORDER_UPDATED'
  | 'PRIVATE_COST_UPDATED'
  | 'STATUS_CHANGED'
  | 'PAYMENT_RECORDED'
  | 'PAYMENT_VERIFIED'
  | 'PAYMENT_SELF_VERIFIED'
  | 'PAYMENT_REJECTED'
  | 'PAYMENT_SELF_REJECTED'
  | 'PAYMENT_MARKED_DUPLICATE'
  | 'PAYMENT_REVERSED'
  | 'REFUND_RECORDED'
  | 'LEDGER_RECALCULATED'
  | 'TXN_LOCKS_BACKFILLED'
  | 'SHIPMENT_UPDATED'
  | 'SHIPMENT_DOC_UPLOADED'
  | 'SHIPMENT_DOC_DELETED'
  | 'SHIPMENT_EVENT_ADDED'
  | 'SUPPLIER_PAYMENT_RECORDED'
  | 'SUPPLIER_PAYMENT_REVERSED'
  | 'TRACKING_LINK_GENERATED'
  | 'TRACKING_LINK_REGENERATED'
  | 'TRACKING_LINK_DISABLED'
  | 'TRACKING_LINK_ENABLED'
  | 'TRACKING_LINK_SYNCED'
  | 'TRACKING_LINK_EXPIRED'
  | 'STOCK_RECEIVED'
  | 'CONVERTED_TO_SALE'
  | 'CANCEL_RECONCILED'
  | 'CUSTOMER_MESSAGE_PREPARED'
  | 'STATS_REBUILT'
  | 'LEGACY_ITEMS_MIGRATED';

export interface PreOrderAuditEntry {
  id: string;
  preOrderId: string;
  preOrderNumber: string;
  action: PreOrderAuditAction;
  summary: string;
  metadata?: Record<string, any>;
  userId: string;
  userName: string;
  userRole: string;
  timestamp: number;
}

export type PreOrderNotificationType =
  | 'payment_pending'
  | 'advance_received'
  | 'payment_verified'
  | 'payment_rejected'
  | 'order_confirmed'
  | 'status_update'
  | 'shipment_updated'
  | 'shipment_delayed'
  | 'arrival_alert'
  | 'arrival_soon'
  | 'arrival_today'
  | 'product_arrived'
  | 'stock_received'
  | 'due_payment_reminder'
  | 'ready_for_delivery'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  | 'refund_alert'
  | 'refund_recorded'
  | 'link_sync_failed'
  | 'general';

export interface PreOrderNotification {
  id: string;
  preOrderId: string;
  preOrderNumber: string;
  subBrand?: string;
  type: PreOrderNotificationType;
  category?: 'event' | 'reminder';
  severity?: 'info' | 'warning' | 'urgent';
  title: string;
  message: string;
  targetTab: string;
  forRoles?: string[];
  forUserIds?: string[];
  readBy: string[];
  snoozedUntilBy?: Record<string, number>;
  dayKey?: string;
  reminderType?: string;
  customerPhone?: string;
  customerName?: string;
  dueAmount?: number;
  estimatedArrivalDate?: string;
  preOrderStatus?: PreOrderStatus;
  createdAt: number;
  createdBy: string;
}

export interface PreOrderReceiptItemBreakdown {
  itemId: string;
  productId: string;
  productName: string;
  variantId: string;
  variantLabel: string;
  receivedQty: number;
  damagedQty: number;
  chinaUnitCost: number;
  shippingCostPerUnit: number;
  shippingCostPortion: number;
  unitLandedCost: number;
  totalGoodLandedCost: number;
  damagedCostLoss: number;
}

export interface PreOrderReceipt {
  id: string;
  preOrderId: string;
  preOrderNumber: string;
  subBrand: string;
  itemId?: string;
  receivedQty: number;
  damagedQty: number;
  productId: string;
  productName: string;
  variantId: string;
  variantLabel: string;
  chinaUnitCost: number;
  shippingCostPerUnit: number;
  shippingCostPortion: number;
  unitLandedCost: number;
  totalGoodLandedCost: number;
  damagedCostLoss: number;
  damagedLossId?: string;
  damagedLossPending?: boolean;
  itemsBreakdown?: PreOrderReceiptItemBreakdown[];
  note?: string;
  idempotencyKey: string;
  receivedBy: string;
  receivedByName: string;
  receivedAt: number;
}

export type AccountingPostingType =
  | 'advance_verified'
  | 'supplier_payment'
  | 'shipping_expense'
  | 'inventory_received'
  | 'convert_to_sale'
  | 'customer_refund'
  | 'cancel_charge'
  | 'supplier_refund_receivable'
  | 'supplier_loss'
  | 'stock_released'
  | 'stock_returned_supplier'
  | 'reversal';

export interface AccountingPosting {
  id: string; // Deterministic ID: po_{preOrderId}_...
  preOrderId: string;
  preOrderNumber: string;
  subBrand: string;
  subBrandId?: string;
  type: AccountingPostingType;
  direction?: 'normal' | 'reversal';
  reversesPostingId?: string;
  sourceDocId?: string;
  method?: string;
  isCashDrawer?: boolean;
  cashDelta: number;
  bankMfsDelta: number;
  customerAdvanceDelta: number;
  inventoryInTransitDelta: number;
  inventoryStockDelta: number;
  salesIncomeDelta: number;
  cogsDelta: number;
  profitDelta: number;
  otherIncomeDelta: number;
  receivableDelta: number;
  lossDelta: number;
  note?: string;
  actorId: string;
  actorName: string;
  timestamp: number;
}

export interface PreOrderConversionLock {
  preOrderId: string;
  preOrderNumber: string;
  orderId: string;
  invoiceId: string;
  invoiceNumber: string;
  convertedAt: number;
  convertedBy: string;
}

export type CancelCustomerResolution = 'full_refund' | 'partial_refund' | 'no_refund' | 'none';
export type CancelSupplierResolution = 'receivable' | 'loss' | 'keep_stock' | 'none';
export type CancelStockResolution = 'release_normal' | 'return_supplier' | 'none';

export interface PreOrderCancellationItemSummary {
  itemId: string;
  productName: string;
  linkedProductId?: string;
  linkedVariantId?: string;
  orderedQty: number;
  receivedQty: number;
  releasedOrReturnedQty: number;
}

export interface PreOrderCancellationSummary {
  reason: string;
  customerResolution: CancelCustomerResolution;
  customerRefundAmount: number;
  customerRefundMethod?: string;
  customerRefundPaymentId?: string;
  retainedChargeAmount: number;
  retainedChargeReason?: string;
  supplierResolution: CancelSupplierResolution;
  supplierSettledAmount: number;
  supplierReceivableId?: string;
  supplierLossId?: string;
  stockResolution: CancelStockResolution;
  releasedOrReturnedQty: number;
  itemSummaries?: PreOrderCancellationItemSummary[];
  cancelledBy: string;
  cancelledByName: string;
  cancelledAt: number;
}

export interface PreOrderIntegrityIssue {
  preOrderId: string;
  preOrderNumber: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
  expected?: number | string;
  actual?: number | string;
}

export interface PreOrderIntegrityReport {
  checkedCount: number;
  issueCount: number;
  errorCount: number;
  warningCount: number;
  issues: PreOrderIntegrityIssue[];
  checkedAt: number;
}

export interface PreOrderStatsSubBrandBucket {
  count: number;
  totalAmount: number;
  advancePaid: number;
  dueAmount: number;
}

export interface PreOrderStats {
  id: string; // 'summary'
  totalOrders: number;
  activeOrders: number;
  chinaOrders: number;
  internationalShipments: number;
  customsClearance: number;
  arrivedProducts: number;
  receivedInStock: number;
  readyForDelivery: number;
  deliveredOrders: number;
  cancelledOrders: number;
  refundedOrders: number;
  convertedOrders: number;
  overdueOrders: number;
  totalOrderValue: number;
  totalAdvanceCollected: number;
  totalCustomerDue: number;
  totalRefunded: number;
  pendingPaymentAmount: number;
  pendingPaymentCount: number;
  customerAdvancesLiability: number;
  supplierPayableEstimate: number;
  statusCounts: Record<PreOrderStatus, number>;
  subBrandStats: Record<string, PreOrderStatsSubBrandBucket>;
  lastUpdatedAt: number;
  lastRebuiltAt?: number;
  rebuiltBy?: string;
}

export interface PreOrderStatsRebuildDiff {
  field: string;
  label: string;
  before: number;
  after: number;
  diff: number;
}

export type PreOrderMessageTemplateKey =
  | 'advance_received'
  | 'order_confirmed'
  | 'shipment_update'
  | 'product_arrived'
  | 'due_payment_reminder'
  | 'ready_for_delivery'
  | 'delivery_confirmation'
  | 'delay_notice';

export interface BilingualMessageTemplate {
  label: string;
  en: string;
  bn: string;
}

export type PreOrderMessageTemplatesMap = Record<PreOrderMessageTemplateKey, BilingualMessageTemplate>;

export interface PreOrderSettings {
  id: string; // 'preOrderSettings'
  enableArrivalSoonReminder: boolean;
  enableArrivalTodayReminder: boolean;
  enableDelayReminder: boolean;
  enableDueReminder: boolean;
  enableReadyDeliveryReminder: boolean;
  arrivalReminderDays: number; // default 3
  dueReminderDays: number; // default 7
  delayGraceDays: number; // default 0
  readyWaitingDays: number; // default 2
  receivedNotConvertedDays: number; // default 3 (Needs Attention N days)
  messageTemplates: PreOrderMessageTemplatesMap;
  updatedAt: number;
  updatedBy?: string;
}

export interface PreOrderListFilterPreset {
  statuses?: PreOrderStatus[];
  subBrand?: string;
  paymentState?: 'ALL' | PreOrderPaymentState;
  overdueOnly?: boolean;
  searchTerm?: string;
  label?: string;
}

// ==========================================
// PART 2: PER-BRAND ACCOUNTING & SHARED COST ALLOCATION TYPES
// ==========================================

export type AllocationBasis = 'revenue' | 'cogs' | 'equal' | 'custom';

export interface SharedAllocationRule {
  basis: AllocationBasis;
  /** Map of selling brand shortCode (e.g. GZ, RTX) -> percentage 0..100 when basis === 'custom' */
  customPercentages?: Record<string, number>;
}

export interface MonthlyAllocationSnapshot {
  month: string; // YYYY-MM (Asia/Dhaka)
  locked: boolean;
  frozenAt: number;
  frozenBy?: string;
  defaultRule: SharedAllocationRule;
  categoryRules: Record<string, SharedAllocationRule>;
  /** Computed weight snapshot by category (and '__DEFAULT__') when locked so historical months never shift */
  frozenSharesByRuleKey?: Record<string, Record<string, number>>;
}

export interface AccountingAllocationSettings {
  defaultRule: SharedAllocationRule;
  categoryRules: Record<string, SharedAllocationRule>;
  monthlySnapshots: Record<string, MonthlyAllocationSnapshot>;
  updatedAt: number;
  updatedBy?: string;
}

export type BrandAccountingViewMode = 'CONSOLIDATED' | 'SHARED' | 'UNASSIGNED' | string;

export interface AllocatedCostBreakdownItem {
  category: string;
  sourceType: 'expense' | 'loss';
  basis: AllocationBasis;
  sharedTotal: number;
  allocatedAmount: number;
  sharePct: number;
}

export interface BrandPnLRow {
  code: string; // Selling brand code, 'parent/shared', or '__UNASSIGNED_LEGACY__'
  label: string;
  accentColor: string;
  kind: 'selling' | 'shared' | 'unassigned';
  ordersCount: number;
  preOrdersCount: number;
  salesRevenue: number;
  manualIncome: number;
  preOrderOtherIncome: number;
  totalRevenue: number;
  cogs: number;
  grossProfit: number;
  directExpenses: number;
  directLosses: number;
  profitBeforeAllocation: number;
  allocatedSharedExpenses: number;
  allocatedSharedLosses: number;
  allocatedSharedTotal: number;
  allocationBreakdown: AllocatedCostBreakdownItem[];
  netProfitAfterAllocation: number;
  customerDueReceivables: number;
  otherReceivablesPending: number;
  customerAdvancesLiability: number;
  warehouseInventoryValue: number;
  warehouseStockUnits: number;
  inventoryInTransit: number;
  fixedAssetPurchases: number;
  investmentsTotal: number;
}

export type AccountingBulkTagCollection =
  | 'expenses'
  | 'incomes'
  | 'companyPurchases'
  | 'companyLosses'
  | 'otherReceivables'
  | 'paymentPlatformLedger'
  | 'importShippingCosts'
  | 'investments'
  | 'accountingPostings';

// ==========================================
// PART 3A: FINANCE SUMMARY TYPES
// ==========================================

export type FinanceSummaryPeriodTab = 'today' | 'this_week' | 'this_month' | 'custom';

export interface FinanceDailyRecord {
  id: string; // `${date}_${subBrand}` e.g. `2026-11-15_GZ` or `2026-11-15_SHARED`
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  subBrand: string; // Selling shortCode, 'SHARED', or '__UNASSIGNED_LEGACY__'
  ordersCount: number;
  salesRevenue: number;
  discountTotal: number;
  deliveryChargeTotal: number;
  salesCollected: number; // amountPaid on orders created on date
  dueCreated: number; // amountDue on orders created on date
  orderPaymentsCollected: number; // Cash/Digital collections recorded on date from paymentHistory
  cogs: number;
  grossProfit: number; // salesRevenue - cogs
  manualIncome: number;
  preOrderOtherIncome: number;
  expensesTotal: number;
  expensesByCategory: Record<string, number>;
  stockInPurchasesTotal: number;
  stockInUnits: number;
  fixedAssetPurchasesTotal: number; // companyPurchases (fixed assets, NOT resale stock)
  lossesTotal: number; // companyLosses (incl. damaged & cancelled pre-order losses)
  lossesByType: Record<string, number>;
  lossMakingOrdersCount: number;
  lossMakingOrdersAmount: number; // Memo only (cost already inside cogs)
  preOrderSupplierPaid: number;
  supplierPaymentsTotal: number;
  cashInflow: number;
  cashOutflow: number;
  updatedAt: number;
  rebuiltAt?: number;
}

export interface FinanceCashSnapshot {
  id: string; // YYYY-MM-DD (Asia/Dhaka)
  date: string;
  openingCash: number;
  cashInflows: number;
  cashOutflows: number;
  closingCash: number;
  recordedAt: number;
  recordedBy?: string;
}

export interface FinancePeriodMetricSet {
  ordersCount: number;
  salesRevenue: number;
  discountTotal: number;
  deliveryChargeTotal: number;
  salesCollected: number;
  dueCreated: number;
  orderPaymentsCollected: number;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number;
  manualIncome: number;
  preOrderOtherIncome: number;
  totalIncome: number; // salesRevenue + manualIncome + preOrderOtherIncome
  expensesTotal: number;
  expensesByCategory: Array<{ category: string; amount: number }>;
  stockInPurchasesTotal: number;
  stockInUnits: number;
  fixedAssetPurchasesTotal: number;
  lossesTotal: number;
  lossesByType: Array<{ type: string; amount: number }>;
  lossMakingOrdersCount: number;
  lossMakingOrdersAmount: number;
  allocatedSharedExpenses: number;
  allocatedSharedLosses: number;
  netProfit: number; // (grossProfit + manualIncome + preOrderOtherIncome) - expensesTotal - lossesTotal - allocatedShared
  netProfitDirectOnly: number;
  netMarginPct: number;
  preOrderSupplierPaid: number;
  supplierPaymentsTotal: number;
  cashInflow: number;
  cashOutflow: number;
  dailySeries: Array<{
    date: string;
    label: string;
    sales: number;
    expenses: number;
    losses: number;
    grossProfit: number;
    netProfit: number;
  }>;
}

export interface FinanceInventoryNowSummary {
  totalQty: number;
  reservedQty: number;
  availableQty: number;
  totalCostValue: number;
  totalSellingValue: number;
  expectedMarginAmount: number;
  expectedMarginPct: number;
  excludedArchivedCount: number;
  excludedPendingOrRejectedCount: number;
  byCategory: Array<{
    category: string;
    qty: number;
    reservedQty: number;
    costValue: number;
    sellingValue: number;
  }>;
  byBrand: Array<{
    code: string;
    label: string;
    qty: number;
    reservedQty: number;
    costValue: number;
    sellingValue: number;
  }>;
}

export interface FinancePreOrderSourcingSummary {
  supplierPaidInPeriod: number;
  supplierPaidForOpenOrders: number;
  goodsInTransitValue: number;
  openPreOrdersCount: number;
  qtyStillToArrive: number;
  customerAdvancesHeld: number;
  customerDueOnPreOrders: number;
  nextExpectedArrivals: Array<{
    id: string;
    preOrderNumber: string;
    customerName: string;
    subBrand: string;
    estimatedDeliveryDate: string;
    remainingQty: number;
    status: string;
    advancePaid: number;
    dueAmount: number;
  }>;
}

export interface FinanceCashPositionSummary {
  totalCashInHand: number;
  customerAdvancesLiability: number;
  ownCashInHand: number;
  totalInvestment: number;
  paymentAccounts: Array<{
    id: string;
    platform: string;
    accountNo: string;
    subBrand: string;
    currentBalance: number;
    pendingSettlement: number;
  }>;
  paymentAccountsTotal: number;
  paymentAccountsPendingTotal: number;
  customerOrderReceivables: number;
  customerPreOrderReceivables: number;
  otherReceivablesPending: number;
  totalCustomerReceivables: number;
  supplierPayables: number;
  preOrderSupplierOpenBalance: number;
  totalSupplierPayables: number;
  baselineCutoffDate?: string;
}

export interface FinanceVerifyRow {
  metric: string;
  summaryValue: number;
  rawValue: number;
  referenceValue?: number;
  referenceLabel?: string;
  diffVsRaw: number;
  diffVsRef?: number;
  status: 'OK' | 'MISMATCH';
}

export interface FinanceVerificationResult {
  monthLabel: string;
  startIso: string;
  endIso: string;
  checkedAt: number;
  allOk: boolean;
  rows: FinanceVerifyRow[];
  overviewCashMatch: {
    financeSummaryCash: number;
    overviewCash: number;
    diff: number;
    status: 'OK' | 'MISMATCH';
  };
  cashIdentity: {
    available: boolean;
    reason?: string;
    openingLabel?: string;
    openingCash?: number;
    inflows?: number;
    outflows?: number;
    expectedClosing?: number;
    actualClosing?: number;
    diff?: number;
    status?: 'OK' | 'MISMATCH';
  };
}

// ==========================================
// PART 3B: MONTHLY CLOSING REPORT TYPES
// ==========================================

export type MonthlyClosingStatus = 'draft' | 'final' | 'changed_after_closing';

export interface MonthlyClosingKeyFigures {
  sales: number;
  cogs: number;
  expenses: number;
  losses: number;
  purchases: number;
  netProfit: number;
}

export interface MonthlyClosingNamedAmountRow {
  label: string;
  count: number;
  amount: number;
  pct?: number;
}

export interface MonthlyClosingTopProductRow {
  productId: string;
  productName: string;
  sku?: string;
  subBrand: string;
  category: string;
  qty: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
}

export interface MonthlyClosingTopCustomerRow {
  customerId: string;
  customerName: string;
  customerPhone: string;
  ordersCount: number;
  totalSpent: number;
  amountPaid: number;
  amountDue: number;
}

export interface MonthlyClosingReportData {
  yearMonth: string;
  monthTitle: string;
  brandScope: string; // 'ALL' | selling shortCode
  brandScopeLabel: string;
  companyName: string;
  parentCreditLine: string;
  startIso: string;
  endIso: string;
  startMs: number;
  endMs: number;
  dateRangeLabel: string;
  isDraft: boolean;
  hasAnyActivity: boolean;
  generatedAt: number;

  // Core Part 3A period metrics & brand breakdown
  periodMetrics: FinancePeriodMetricSet;
  perBrandMetrics: Record<string, FinancePeriodMetricSet>;
  brandComparison: {
    rows: BrandPnLRow[];
    sharedRow: BrandPnLRow;
    unassignedRow: BrandPnLRow;
    consolidated: {
      ordersCount: number;
      preOrdersCount: number;
      salesRevenue: number;
      manualIncome: number;
      preOrderOtherIncome: number;
      totalRevenue: number;
      cogs: number;
      grossProfit: number;
      directExpenses: number;
      sharedExpensesTotal: number;
      unassignedExpensesTotal: number;
      totalExpenses: number;
      directLosses: number;
      sharedLossesTotal: number;
      unassignedLossesTotal: number;
      totalLosses: number;
      allocatedSharedTotal: number;
      unallocatedSharedRemainder: number;
      netProfit: number;
      reconciliationDiff: number;
    };
  };

  // Section 1: Sales
  section1Sales: {
    ordersCount: number;
    salesRevenue: number;
    discountTotal: number;
    deliveryChargeTotal: number;
    salesCollected: number;
    dueCreated: number;
    orderPaymentsCollected: number;
    manualIncome: number;
    preOrderOtherIncome: number;
    totalIncome: number;
    dailySales: Array<{
      date: string;
      label: string;
      ordersCount: number;
      salesRevenue: number;
      cogs: number;
      grossProfit: number;
    }>;
    byChannel: MonthlyClosingNamedAmountRow[];
    byPaymentMethod: MonthlyClosingNamedAmountRow[];
    topProductsByRevenue: MonthlyClosingTopProductRow[];
    topProductsByQty: MonthlyClosingTopProductRow[];
    bestCustomers: MonthlyClosingTopCustomerRow[];
    cancelledOrdersCount: number;
    cancelledOrdersValue: number;
  };

  // Section 2: Purchases (Inventory Stock-In vs Fixed Assets separate)
  section2Purchases: {
    stockInUnits: number;
    stockInPurchasesTotal: number;
    stockInBySupplier: MonthlyClosingNamedAmountRow[];
    stockInByCategory: MonthlyClosingNamedAmountRow[];
    fixedAssetPurchasesTotal: number;
    fixedAssetPurchases: Array<{
      id: string;
      date: string;
      title: string;
      category: string;
      supplier: string;
      paidVia: string;
      subBrand: string;
      amount: number;
    }>;
  };

  // Section 3: COGS & Gross Profit
  section3Cogs: {
    salesRevenue: number;
    cogs: number;
    grossProfit: number;
    grossMarginPct: number;
    byCategory: Array<{
      category: string;
      qty: number;
      revenue: number;
      cogs: number;
      grossProfit: number;
      marginPct: number;
    }>;
    byBrand: Array<{
      code: string;
      label: string;
      ordersCount: number;
      salesRevenue: number;
      cogs: number;
      grossProfit: number;
      marginPct: number;
    }>;
  };

  // Section 4: Expenses
  section4Expenses: {
    expensesTotal: number;
    allocatedSharedExpenses: number;
    byCategory: Array<{ category: string; count: number; amount: number; pct: number }>;
    topExpenses: Array<{
      id: string;
      date: string;
      category: string;
      paymentMethod: string;
      supplierName: string;
      subBrand: string;
      notes: string;
      amount: number;
    }>;
  };

  // Section 5: Losses & Loss-Making Orders
  section5Losses: {
    lossesTotal: number;
    allocatedSharedLosses: number;
    damagedStockCount: number;
    damagedStockAmount: number;
    writeOffsAmount: number;
    byType: Array<{ type: string; count: number; amount: number; pct: number }>;
    companyLossesList: Array<{
      id: string;
      date: string;
      title: string;
      reason: string;
      subBrand: string;
      amount: number;
    }>;
    lossMakingOrdersCount: number;
    lossMakingOrdersLossAmount: number;
    lossMakingOrdersList: Array<{
      orderId: string;
      date: string;
      customerName: string;
      subBrand: string;
      revenue: number;
      cogs: number;
      lossAmount: number;
    }>;
  };

  // Section 7: Inventory at Month End
  section7Inventory: FinanceInventoryNowSummary & {
    outOfStockCount: number;
    lowStockCount: number;
    isExactMonthEnd: boolean;
    valuationNote: string;
  };

  // Section 8: Pre-Order & Sourcing
  section8PreOrders: FinancePreOrderSourcingSummary & {
    createdInMonthCount: number;
    receivedInMonthCount: number;
    deliveredInMonthCount: number;
    cancelledInMonthCount: number;
  };

  // Section 9: Receivables & Payables
  section9ReceivablesPayables: {
    customerDueTotal: number;
    customerDueOrderTotal: number;
    customerDuePreOrderTotal: number;
    customerDueAging: {
      bucket0_30: number;
      bucket31_60: number;
      bucket61_90: number;
      bucket90Plus: number;
    };
    supplierBalancesTotal: number;
    supplierBalances: Array<{
      id: string;
      name: string;
      subBrand: string;
      totalPurchases: number;
      totalPaid: number;
      outstandingDue: number;
    }>;
    otherReceivablesTotal: number;
    otherReceivablesList: Array<{
      id: string;
      borrowerName: string;
      type: string;
      paidDate: string;
      subBrand: string;
      pendingAmount: number;
      status: string;
    }>;
  };

  // Section 10: Cash & Balances
  section10CashBalances: {
    openingCash: number;
    openingSource: 'previous_closing_snapshot' | 'daily_snapshot' | 'baseline_fallback';
    openingLabel: string;
    moneyIn: number;
    moneyOut: number;
    expectedClosingCash: number;
    actualClosingCash: number;
    closingDifference: number;
    cashIdentityOk: boolean;
    isExactMonthEndCash: boolean;
    cashModeNote: string;
    customerAdvancesHeld: number;
    ownCash: number;
    ownerInvestmentTotal: number;
    ownerInvestmentInMonth: number;
    accounts: FinanceCashPositionSummary['paymentAccounts'];
    paymentAccountsTotal: number;
    paymentAccountsPendingTotal: number;
  };

  // Section 12: Verification & Assumptions
  verification: FinanceVerificationResult;
  overviewBaselineSummary: {
    totalCashInHand: number;
    ownCashInHand: number;
    totalInvestment: number;
    customerAdvancesLiability: number;
    totalCustomerReceivables: number;
    netProfitConsolidated: number;
  };
  assumptions: string[];
}

export interface MonthlyClosingDriftItem {
  metric: string;
  closedValue: number;
  currentRawValue: number;
  diff: number;
}

export interface MonthlyClosingDriftResult {
  changed: boolean;
  checkedAt: number;
  diffs: MonthlyClosingDriftItem[];
}

export interface MonthlyClosingVersionDoc {
  id: string; // e.g. 'v1'
  version: number;
  docId: string; // parent monthlyClosings doc ID
  yearMonth: string;
  brandScope: string;
  monthTitle: string;
  dateRangeLabel: string;
  startIso: string;
  endIso: string;
  status: 'draft' | 'final';
  reason: string;
  isAutoGenerated: boolean;
  generatedAt: number;
  generatedBy: string;
  generatedByName: string;
  pdfUrl?: string;
  storagePath?: string;
  pdfSizeBytes?: number;
  keyFigures: MonthlyClosingKeyFigures;
  reportData: MonthlyClosingReportData;
}

export interface MonthlyClosingDoc {
  id: string; // e.g. '2026-11' (consolidated) or '2026-11__GZ' (per-brand)
  yearMonth: string; // 'YYYY-MM'
  brandScope: string; // 'ALL' | shortCode
  brandScopeLabel: string;
  monthTitle: string; // 'November 2026'
  dateRangeLabel: string; // '01 Nov 2026 - 30 Nov 2026'
  startIso: string;
  endIso: string;
  status: MonthlyClosingStatus;
  latestVersion: number;
  latestGeneratedAt: number;
  latestGeneratedBy: string;
  latestGeneratedByName: string;
  latestReason: string;
  latestPdfUrl?: string;
  latestStoragePath?: string;
  latestPdfSizeBytes?: number;
  isAutoGenerated: boolean;
  keyFigures: MonthlyClosingKeyFigures;
  driftDetected?: boolean;
  driftCheckedAt?: number;
  driftDiffs?: MonthlyClosingDriftItem[];
  reportData: MonthlyClosingReportData;
}

export interface MonthlyClosingLockDoc {
  id: string; // yearMonth
  yearMonth: string;
  ownerUid: string;
  ownerEmail?: string;
  status: 'in_progress' | 'completed' | 'failed';
  startedAt: number;
  expiresAt: number;
  completedAt?: number;
  versionGenerated?: number;
}

// ==========================================
// NEW FINANCE MODULE TYPES (fin_* COLLECTIONS)
// ==========================================

export type FinNumberDisplayFormat = 'bn' | 'en';

export type FinAccountType = 'bank' | 'cash' | 'mfs';

export type FinAccountRole = 'main_bank' | 'cash' | 'collection_wallet' | 'reserve' | 'other';

export interface FinAccount {
  id: string;
  name: string;
  type: FinAccountType;
  role: FinAccountRole;
  openingBalance: number;
  currentBalance: number;
  active: boolean;
  isSystemSeeded: boolean;
  sortOrder: number;
  note?: string;
  lastLedgerEntryId?: string;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
  updatedBy: string;
}

export type FinCoaCategory = 'asset' | 'liability' | 'equity' | 'income' | 'expense' | 'loss';

export interface FinCoaAccount {
  code: string;
  name: string;
  category: FinCoaCategory;
  normalSide: 'debit' | 'credit';
  cashAccountId?: string;
  description?: string;
}

export type FinLedgerEntryType =
  | 'opening'
  | 'capital'
  | 'income'
  | 'expense'
  | 'loss'
  | 'transfer'
  | 'reversal'
  | 'sale'
  | 'advance'
  | 'courier_settlement'
  | 'supplier_payment'
  | 'adjustment';

export interface FinLedgerLine {
  coaCode: string;
  coaName: string;
  category: FinCoaCategory;
  debit: number;
  credit: number;
  cashAccountId?: string;
  memo?: string;
}

export interface FinLedgerSource {
  type:
    | 'opening_wizard'
    | 'pre_order_payment'
    | 'manual_transfer'
    | 'manual_sweep'
    | 'manual_expense'
    | 'manual_income'
    | 'manual_loss'
    | 'manual_batch'
    | 'manual_reversal'
    | 'receivable_adjustment'
    | 'receivable_payment'
    | 'order'
    | 'courier_settlement'
    | 'supplier_payment'
    | 'system';
  id?: string;
  preOrderId?: string;
  preOrderNumber?: string;
  customerName?: string;
  note?: string;
}

export interface FinLedgerEntry {
  id: string;
  date: string; // Asia/Dhaka YYYY-MM-DD
  type: FinLedgerEntryType;
  amount: number;
  category?: string;
  description: string;
  note?: string;
  lines: FinLedgerLine[];
  totalDebit: number;
  totalCredit: number;
  accountIds: string[];
  isPreOpening: boolean;
  isOpening: boolean;
  sellingBrand?: string;
  reversesEntryId?: string;
  reversesEntryType?: FinLedgerEntryType;
  reversesEntryDate?: string;
  reversedByEntryId?: string;
  reversalReason?: string;
  pairedEntryId?: string;
  batchId?: string;
  receiptUrl?: string;
  receiptAttached?: boolean;
  source: FinLedgerSource;
  createdAt: number;
  createdBy: string;
  createdByName: string;
}

export type FinAuditAction =
  | 'OPENING_CONFIRMED'
  | 'ACCOUNT_CREATED'
  | 'ACCOUNT_UPDATED'
  | 'TRANSFER_POSTED'
  | 'SWEEP_POSTED'
  | 'ENTRY_REVERSED'
  | 'COURIER_CREATED'
  | 'COURIER_UPDATED'
  | 'CATEGORY_UPDATED'
  | 'SETTINGS_UPDATED'
  | 'RECEIVABLE_CREATED'
  | 'RECEIVABLE_UPDATED'
  | 'RECEIVABLE_PAYMENT_RECEIVED'
  | 'BATCH_LEDGER_POSTED'
  | 'RECEIPT_ATTACHED'
  | 'LEDGER_POSTED'
  | 'BALANCE_RECOMPUTED'
  | 'CORRECTION_APPLIED'
  | 'OVERRIDDEN_NEGATIVE_BALANCE';

export interface FinAuditEntry {
  id: string;
  action: FinAuditAction;
  targetCollection: string;
  targetId: string;
  summary: string;
  details?: Record<string, unknown>;
  actorUid: string;
  actorEmail: string;
  actorName: string;
  createdAt: number;
}

export interface FinAutoPostingFlags {
  salesPayments: boolean;
  advances: boolean;
  courierSettlement: boolean;
  supplierPayments: boolean;
}

export interface FinSettings {
  id: 'config';
  numberFormat: FinNumberDisplayFormat;
  autoPosting: FinAutoPostingFlags;
  defaultCashAccountId?: string;
  saleRecognitionPoint?: 'confirmation' | 'delivered';
  legacyAccountingPostingsEnabled?: boolean;
  courierUnsettledThresholdDays?: number;
  openingConfirmed: boolean;
  openingDate: string;
  openingConfirmedAt?: number;
  openingConfirmedBy?: string;
  openingConfirmedByName?: string;
  updatedAt: number;
  updatedBy?: string;
}

export type FinCategoryGroup = 'expense' | 'income' | 'loss';

export interface FinCategory {
  id: string;
  name: string;
  group: FinCategoryGroup;
  coaCode: string;
  active: boolean;
  isDefault: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface FinReceiptAttachment {
  id: string; // ledger entryId
  entryId: string;
  url: string;
  thumbUrl?: string;
  fileName?: string;
  uploadedAt: number;
  uploadedBy: string;
}

export interface FinCategoryTotalBreakdown {
  category: string;
  type: FinCategoryGroup;
  totalAmount: number;
  count: number;
}

export interface FinLedgerSummaryAggregations {
  totalExpense: number;
  expenseCount: number;
  totalIncome: number;
  incomeCount: number;
  totalLoss: number;
  lossCount: number;
  totalTransfer: number;
  transferCount: number;
  topCategories: FinCategoryTotalBreakdown[];
}

export type FinCourierDeliveryType = 'external_courier' | 'own_delivery';

export interface FinCourier {
  id: string;
  name: string;
  coverageNote: string;
  deliveryType: FinCourierDeliveryType;
  defaultSettlementAccountId: string;
  active: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export type FinReceivableType =
  | 'other_receivable'
  | 'customer_due_opening'
  | 'supplier_payable_opening'
  | 'courier_receivable_opening';

export interface FinReceivableEntry {
  id: string;
  type: FinReceivableType;
  personName: string;
  description: string;
  amount: number | null;
  status: 'open' | 'settled' | 'void';
  isOpening: boolean;
  date: string;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
}

export interface FinOrderReservedFinancials {
  invoiceTotal: number;
  deliveryChargeBilled: number;
  courierFeeActual: number;
  prepaid: number;
  codAmount: number;
  courierRemit: number;
  courierShortfallPayable: number;
  deliveryMargin: number;
  deliveryIncome: number;
  isOwnDelivery: boolean;
}

export interface FinOpeningExpenseDraft {
  id: string;
  description: string;
  coaCode: string;
  coaName: string;
  amount: number;
}

export interface FinOpeningLossDraft {
  id: string;
  description: string;
  amount: number;
}

export interface FinOpeningLinkedPaymentMatch {
  paymentId: string;
  preOrderId: string;
  preOrderNumber?: string;
  customerName?: string;
  amount: number;
  method?: string;
  date?: string;
}

export interface FinOpeningCustomReceivableDraft {
  id: string;
  type: FinReceivableType;
  personName: string;
  description: string;
  amount: number;
}

export interface FinOpeningWizardPayload {
  openingDate: string;
  investmentAmount: number;
  cityBankBalance: number;
  customerAdvanceAmount: number;
  cashInHandBalance: number;
  bkashBalance: number;
  nagadBalance: number;
  rocketBalance: number;
  redotpayBalance: number;
  expenses: FinOpeningExpenseDraft[];
  losses: FinOpeningLossDraft[];
  sakibulAmount: number | null;
  customerDueOpening: number;
  supplierPayableOpening: number;
  courierReceivableOpening: number;
  customItems: FinOpeningCustomReceivableDraft[];
}

export interface FinOpeningReconciliation {
  investmentAmount: number;
  totalPreOpeningExpenses: number;
  totalPreOpeningLosses: number;
  combinedPreOpeningOutflows: number;
  expectedNetWorth: number;
  openingAccountTotal: number;
  cityBankOwnMoney: number;
  inventoryAtCost: number;
  otherReceivablesTotal: number;
  customerDueOpening: number;
  courierReceivableOpening: number;
  knownAssets: number;
  customerAdvanceLiability: number;
  supplierPayableOpening: number;
  knownLiabilities: number;
  knownNetWorth: number;
  unexplainedDifference: number;
}

export interface FinSummaryBrandRollup {
  sales: number;
  cogs: number;
  collected: number;
  orders: number;
}

export interface FinSummaryCategoryRollup {
  category: string;
  type: FinCategoryGroup;
  totalAmount: number;
  count: number;
}

export interface FinGlobalSummaryDoc {
  id: 'global';
  coa1300Balance: number;
  coa2100Balance: number;
  coa2150Balance: number;
  coa2300Balance: number;
  totalIncome: number;
  incomeCount: number;
  totalExpense: number;
  expenseCount: number;
  totalLoss: number;
  lossCount: number;
  totalTransfer: number;
  transferCount: number;
  topCategories: Record<string, FinSummaryCategoryRollup>;
  productSalesRevenue?: number;
  cogs?: number;
  totalCollected?: number;
  deliveryMarginNet?: number;
  dueCreatedNet?: number;
  recognizedOrderCount?: number;
  belowCostCount?: number;
  byBrand?: Record<string, FinSummaryBrandRollup>;
  collectedByAccount?: Record<string, number>;
  ledgerCount: number;
  lastLedgerEntryId?: string;
  lastLedgerDate?: string;
  updatedAt: number;
  rebuiltAt?: number;
  rebuiltFromDate?: string;
  rebuiltToDate?: string;
}

export interface FinDailySummaryDoc {
  id: string; // daily_{YYYY-MM-DD}
  date: string; // YYYY-MM-DD
  totalIncome: number;
  incomeCount: number;
  totalExpense: number;
  expenseCount: number;
  totalLoss: number;
  lossCount: number;
  totalTransfer: number;
  transferCount: number;
  categories: Record<string, FinSummaryCategoryRollup>;
  productSalesRevenue: number;
  cogs: number;
  totalCollected: number;
  deliveryHeldNet: number;
  deliveryMarginNet: number;
  courierDueNet: number;
  dueCreatedNet: number;
  recognizedOrderCount: number;
  belowCostCount: number;
  byBrand: Record<string, FinSummaryBrandRollup>;
  collectedByAccount: Record<string, number>;
  lastLedgerEntryId?: string;
  updatedAt: number;
}

export interface FinBalanceIntegrityAccountCheck {
  accountId: string;
  accountName: string;
  storedCurrentBalance: number;
  openingBalance: number;
  ledgerDeltaInRange: number;
  computedFromOpeningAndRange: number;
  ledgerComputedBalance: number;
  difference: number;
  drift: number;
  hasDrift: boolean;
}

export interface FinBalanceIntegrityReport {
  startDate: string;
  endDate: string;
  scannedEntries: number;
  reversedEntriesInScan: number;
  truncated: boolean;
  fullRangeFromOpening: boolean;
  accountChecks: FinBalanceIntegrityAccountCheck[];
  computedCoa: {
    coa1300Balance: number;
    coa2100Balance: number;
    coa2150Balance: number;
    coa2300Balance: number;
  };
  storedGlobalSummary: {
    coa1300Balance: number;
    coa2100Balance: number;
    coa2150Balance: number;
    coa2300Balance: number;
  };
  unbalancedEntriesCount: number;
  unbalancedEntries: Array<{
    id: string;
    date: string;
    type: string;
    totalDebits: number;
    totalCredits: number;
  }>;
  checkedAt: number;
}



