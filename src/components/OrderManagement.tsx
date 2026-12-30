import React, { useState, useEffect, useMemo, useRef } from 'react';
import CatalogItemSelection from "./CatalogItemSelection";
import { 
  Search, 
  Plus, 
  Trash2, 
  AlertCircle, 
  Check, 
  Clock, 
  Package, 
  Truck, 
  CheckCircle, 
  RotateCcw, 
  Eye, 
  ChevronRight, 
  User, 
  Phone, 
  MapPin, 
  Layers, 
  DollarSign, 
  ChevronLeft,
  X,
  CreditCard,
  Edit,
  Activity,
  UserCheck,
} from 'lucide-react';
import { 
  Order, 
  Customer, 
  Product, 
  Variant, 
  UserProfile, 
  OrderItem, 
  OrderStatusHistory, 
  OrderStatus,
  SalesChannel,
  CourierName,
  PaymentMethod,
  PaymentStatus,
  SubBrand,
  CompanySettings,
  FinAccount
} from '../types';
import type { QueryDocumentSnapshot, DocumentData } from '../firebase/meteredFirestore';
import { 
  getOrdersPage,
  getCollectionCount,
  getCustomers, 
  getProductsPage, 
  addOrder, 
  addCustomer, 
  updateOrderAndHandleStock, 
  recalculateCustomerStats,
  deleteOrder,
  generateInvoiceForOrder,
  recordOrderPayment,
  deleteOrderPayment,
  updateOrderFullDetails,
  getVariantAvailableStock,
  localStore
} from '../firebase/db';
import { useVirtualRows } from '../hooks/useVirtualRows';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
  isActiveSellingSubBrandCode,
  isLegacySatCode,
  matchesGlobalBrandFilter,
  normalizeSubBrandCode,
  resolveDefaultSellingSubBrand,
} from '../utils/subBrands';
import {
  formatVariantLabel,
  getActiveVariants,
  resolveVariantByOrderItem,
  resolveVariantCostPrice,
  resolveVariantSellingPrice,
} from '../utils/productVariants';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { getFinAccounts } from '../finance/finDb';
import {
  computeStaffCourierDue,
  manualPostOrderToFinanceTransaction,
  recordOrderPayCourierFeeTransaction,
  recordOrderReturnCourierCostTransaction,
} from '../finance/salesPosting';
import { AnimatedNumber, useToast } from '../design-system';
import { roundMoney2 } from '../finance/format';
import SafeModalPortal from './SafeModalPortal';

interface OrderManagementProps {
  user: UserProfile | null;
  initialOrderId?: string | null;
  clearInitialOrderId?: () => void;
  initialCreateMode?: boolean;
  clearInitialCreateMode?: () => void;
  onCreateModeChange?: (isOpen: boolean) => void;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  companySettings?: CompanySettings | null;
}

export default function OrderManagement({ 
  user, 
  initialOrderId,
  clearInitialOrderId,
  initialCreateMode = false,
  clearInitialCreateMode,
  onCreateModeChange,
  subBrands,
  globalBrandFilter = 'ALL',
  companySettings
}: OrderManagementProps) {
  const { showToast } = useToast();
  // Lists
  const [orders, setOrders] = useState<Order[]>(() => localStore.get<Order[]>('orders') || []);
  const [customers, setCustomers] = useState<Customer[]>(() => localStore.get<Customer[]>('customers') || []);
  const [products, setProducts] = useState<Product[]>(() => {
    const cached =
      localStore.get<Product[]>('products_active') ||
      localStore.get<Product[]>('products_archived') ||
      localStore.get<Product[]>('products') ||
      [];
    return cached.filter(p => p.status === 'approved' && !p.archived);
  });
  
  // Loading & pagination states
  const [loading, setLoading] = useState<boolean>(() => !(localStore.get<Order[]>('orders')?.length));
  const [lastOrderDoc, setLastOrderDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [totalOrdersCount, setTotalOrdersCount] = useState<number>(0);
  const [hasMoreOrders, setHasMoreOrders] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSizeChoice, setPageSizeChoice] = useState<'25' | '100' | 'all'>('25');
  const pageSize = pageSizeChoice === 'all' ? Math.max(25, orders.length) : Number(pageSizeChoice);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Search, Filter & Sort states
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [subBrandFilter, setSubBrandFilter] = useState('');
  const [salesChannelFilter, setSalesChannelFilter] = useState('');
  const [courierFilter, setCourierFilter] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('');
  
  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [editingTracking, setEditingTracking] = useState(false);
  const [trackingNumberForm, setTrackingNumberForm] = useState('');

  // Custom confirmation dialog state
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  // Create Order Wizard States
  const [wizardStep, setWizardStep] = useState(1);
  
  // Wizard Form Fields
  // Step 1: Customer
  const [isNewCustomer, setIsNewCustomer] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custAddress, setCustAddress] = useState('');
  const [custSubBrand, setCustSubBrand] = useState('');
  const [custNotes, setCustNotes] = useState('');
  
  const defaultSellingSubBrand = useMemo(
    () => resolveDefaultSellingSubBrand({ globalBrandFilter, user, subBrands, companySettings }),
    [globalBrandFilter, user, subBrands, companySettings]
  );

  // Step 2: Settings
  const [orderSubBrand, setOrderSubBrand] = useState<string>(() =>
    resolveDefaultSellingSubBrand({ globalBrandFilter, user, subBrands, companySettings })
  );
  const [orderSalesChannel, setOrderSalesChannel] = useState<'Facebook' | 'TikTok' | 'Instagram' | 'Daraz' | 'CartUp' | 'Packly' | 'Direct/WhatsApp'>('Direct/WhatsApp');
  const [orderCourier, setOrderCourier] = useState<CourierName>('CarryBee (Inside Dhaka)');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [orderNotes, setOrderNotes] = useState('');

  // Step 3: Items selection
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const [itemProductId, setItemProductId] = useState('');
  const [itemVariantId, setItemVariantId] = useState('');
  const [itemQty, setItemQty] = useState<number>(1);
  const [itemPrice, setItemPrice] = useState<number>(0);

  // Step 4: Payments & Adjustments
  const [orderPaymentMethod, setOrderPaymentMethod] = useState<'Cash' | 'bKash' | 'Nagad' | 'Bank Transfer'>('Cash');
  const [orderPaymentStatus, setOrderPaymentStatus] = useState<'Paid' | 'Due' | 'Partial'>('Due');
  const [orderAmountPaid, setOrderAmountPaid] = useState<number>(0);
  const [orderDiscount, setOrderDiscount] = useState<string>('');
  const [orderShippingCharge, setOrderShippingCharge] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);

  // Partial Payment and Manual Invoice States
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'bKash' | 'Nagad' | 'Bank'>('Cash');
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [invoiceGenerating, setInvoiceGenerating] = useState(false);

  // Finance courier fee / return cost / manual post modal states (Super Admin only)
  const [finAccounts, setFinAccounts] = useState<FinAccount[]>([]);
  const [payCourierModalOpen, setPayCourierModalOpen] = useState(false);
  const [payCourierFeeInput, setPayCourierFeeInput] = useState('');
  const [payCourierAccountId, setPayCourierAccountId] = useState('city_bank');
  const [payCourierDate, setPayCourierDate] = useState(() => getDhakaIsoDate());
  const [payCourierNote, setPayCourierNote] = useState('');
  const [payCourierOverdraftReason, setPayCourierOverdraftReason] = useState('');
  const [payCourierSubmitting, setPayCourierSubmitting] = useState(false);

  const [returnCostModalOpen, setReturnCostModalOpen] = useState(false);
  const [returnCostAmount, setReturnCostAmount] = useState('');
  const [returnCostAccountId, setReturnCostAccountId] = useState('courier_payable');
  const [returnCostDate, setReturnCostDate] = useState(() => getDhakaIsoDate());
  const [returnCostNote, setReturnCostNote] = useState('');
  const [returnCostOverdraftReason, setReturnCostOverdraftReason] = useState('');
  const [returnCostSubmitting, setReturnCostSubmitting] = useState(false);
  const [deletePaymentOverdraftReason, setDeletePaymentOverdraftReason] = useState('');

  const [manualPostingOrder, setManualPostingOrder] = useState(false);

  // Edit Order Modal States
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editCustomerPhone, setEditCustomerPhone] = useState('');
  const [editDeliveryAddress, setEditDeliveryAddress] = useState('');
  const [editSubBrand, setEditSubBrand] = useState<string>(() =>
    resolveDefaultSellingSubBrand({ globalBrandFilter, user, subBrands, companySettings })
  );
  const [editSalesChannel, setEditSalesChannel] = useState<SalesChannel>('Direct/WhatsApp');
  const [editCourier, setEditCourier] = useState<CourierName>('CarryBee (Inside Dhaka)');
  const [editCourierTrackingNumber, setEditCourierTrackingNumber] = useState('');
  const [editOrderNotes, setEditOrderNotes] = useState('');
  const [editItems, setEditItems] = useState<OrderItem[]>([]);
  const [editShippingCharge, setEditShippingCharge] = useState<string>('0');
  const [editDiscountAmount, setEditDiscountAmount] = useState<string>('0');
  const [editAmountPaid, setEditAmountPaid] = useState<string>('0');
  const [editPaymentMethod, setEditPaymentMethod] = useState<PaymentMethod>('Cash');
  const [editPaymentStatus, setEditPaymentStatus] = useState<PaymentStatus>('Due');

  // Quick Add item states inside edit modal
  const [editAddItemProductId, setEditAddItemProductId] = useState('');
  const [editAddItemVariantId, setEditAddItemVariantId] = useState('');
  const [editAddItemPrice, setEditAddItemPrice] = useState<number>(0);
  const [editAddItemQty, setEditAddItemQty] = useState<number>(1);

  const [deliveryOverrideModal, setDeliveryOverrideModal] = useState<{
    open: boolean;
    reason: string;
  }>({ open: false, reason: '' });

  const isSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const isAdminOrSuper = isSuperAdmin || user?.role === 'admin';
  const hasManageOrders = isSuperAdmin || 
    (user?.permissionOverrides?.manageOrders === true) || 
    (user?.permissionOverrides?.manageOrders !== false && user?.role === 'admin');

  const activeSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false, companySettings }),
    [subBrands, companySettings]
  );
  const allSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: true, companySettings }),
    [subBrands, companySettings]
  );
  const allowedBrandIds = useMemo(
    () => getUserAllowedSubBrandIds(user, subBrands, { includeInactive: true, companySettings }),
    [user, subBrands, companySettings]
  );
  const activeAllowedBrands = useMemo(
    () => activeSellingSubBrands.filter((sb) => allowedBrandIds.includes(sb.shortCode)),
    [activeSellingSubBrands, allowedBrandIds]
  );
  const filterBrandOptions = useMemo(
    () => (isAdminOrSuper ? allSellingSubBrands : allSellingSubBrands.filter((sb) => allowedBrandIds.includes(sb.shortCode))),
    [isAdminOrSuper, allSellingSubBrands, allowedBrandIds]
  );

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, statusFilter, subBrandFilter, salesChannelFilter, courierFilter, paymentStatusFilter, dateFrom, dateTo]);

  const referenceLoadedRef = useRef(false);

  const fetchData = async (
    fromVal: string = dateFrom,
    toVal: string = dateTo,
    includeReference: boolean = !referenceLoadedRef.current
  ) => {
    if (orders.length === 0) setLoading(true);
    setError('');
    try {
      const ordersPagePromise = getOrdersPage({
        pageSize: 30,
        dateFrom: fromVal || undefined,
        dateTo: toVal || undefined,
      });

      if (includeReference) {
        const [ordersPage, totalCount, customersData, productsData] = await Promise.all([
          ordersPagePromise,
          getCollectionCount('orders').catch(() => 0),
          getCustomers({ limitCount: 60 }),
          getProductsPage({ pageSize: 30, archived: false, status: 'approved' }).then((p) => p.items)
        ]);
        referenceLoadedRef.current = true;
        setOrders(ordersPage.items || []);
        setLastOrderDoc(ordersPage.lastDoc);
        setHasMoreOrders(ordersPage.hasMore);
        if (totalCount > 0) setTotalOrdersCount(totalCount);
        setCustomers(customersData || []);
        const approvedProducts = (productsData || []).filter(p => p.status === 'approved' && !p.archived);
        setProducts(approvedProducts);
      } else {
        const ordersPage = await ordersPagePromise;
        setOrders(ordersPage.items || []);
        setLastOrderDoc(ordersPage.lastDoc);
        setHasMoreOrders(ordersPage.hasMore);
      }
    } catch (err: any) {
      console.error('OrderManagement: Error fetching logs:', err);
      setError('Could not retrieve active records. Verify Firestore rules.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData(dateFrom, dateTo);
  }, [dateFrom, dateTo]);

  const handleLoadMoreOrders = async () => {
    if (!lastOrderDoc || loadingMore) return;
    setLoadingMore(true);
    try {
      const ordersPage = await getOrdersPage({
        pageSize: 30,
        cursor: lastOrderDoc,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      });
      setOrders((prev) => [...prev, ...(ordersPage.items || [])]);
      setLastOrderDoc(ordersPage.lastDoc);
      setHasMoreOrders(ordersPage.hasMore);
    } catch (err) {
      console.error('OrderManagement: Load more orders failed:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (initialOrderId && orders.length > 0) {
      const o = orders.find(x => x.id === initialOrderId);
      if (o) {
        setSelectedOrder(o);
      }
      if (clearInitialOrderId) {
        clearInitialOrderId();
      }
    }
  }, [initialOrderId, orders, clearInitialOrderId]);

  useEffect(() => {
    if (initialCreateMode) {
      if (hasManageOrders) {
        setOrderSubBrand(defaultSellingSubBrand);
        setShowCreateModal(true);
      }
      clearInitialCreateMode?.();
    }
  }, [initialCreateMode, hasManageOrders, clearInitialCreateMode, defaultSellingSubBrand]);

  useEffect(() => {
    onCreateModeChange?.(showCreateModal);
  }, [showCreateModal]);

  // Helper validation
  const validateBdPhone = (phone: string) => {
    const regex = /^(?:\+88)?01[3-9]\d{8}$/;
    return regex.test(phone.trim());
  };

  // Autocomplete search for customer
  const filteredCustomersSearch = customerSearch.trim() === '' ? [] :
    customers.filter(c => 
      (c.name || '').toLowerCase().includes(customerSearch.toLowerCase()) || 
      (c.phone || '').includes(customerSearch) ||
      (c.customerId ? c.customerId.toLowerCase().includes(customerSearch.toLowerCase()) : false)
    ).slice(0, 5);

  const handleSelectCustomer = (c: Customer) => {
    setSelectedCustomerId(c.id);
    setIsNewCustomer(false);
    setCustName(c.name);
    setCustPhone(c.phone);
    setCustAddress(c.address || '');
    setDeliveryAddress(c.address || '');
    setCustSubBrand(c.subBrand || '');
    setCustomerSearch(`${c.name} (${c.phone})`);
  };

  const handleStartNewCustomerForm = () => {
    setIsNewCustomer(true);
    setSelectedCustomerId('');
    setCustName('');
    setCustPhone('');
    setCustAddress('');
    setDeliveryAddress('');
    setCustSubBrand(orderSubBrand);
    setCustNotes('');
    setCustomerSearch('New Customer Form');
  };

  // Items select options
  const selectedProductObj = products.find(p => p.id === itemProductId);
  const activeVariants = getActiveVariants(selectedProductObj);

  // Update item defaults on product or variant change
  useEffect(() => {
    if (selectedProductObj) {
      if (activeVariants.length > 0) {
        const first = activeVariants[0];
        setItemVariantId(first.id);
        setItemPrice(resolveVariantSellingPrice(selectedProductObj, first));
      } else {
        setItemVariantId('');
        setItemPrice(selectedProductObj.sellingPrice || 0);
      }
    }
  }, [itemProductId]);

  useEffect(() => {
    if (selectedProductObj && itemVariantId) {
      const matched = activeVariants.find(v => v.id === itemVariantId) || selectedProductObj.variants?.find(v => v.id === itemVariantId);
      if (matched) {
        setItemPrice(resolveVariantSellingPrice(selectedProductObj, matched));
      }
    }
  }, [itemVariantId]);

  const handleAddItem = () => {
    if (!itemProductId || !itemVariantId) return;
    
    const prod = products.find(p => p.id === itemProductId);
    const variant = prod?.variants.find(v => v.id === itemVariantId);
    
    if (!prod || !variant) return;

    const availStock = getVariantAvailableStock(variant);
    const existingQty = orderItems.find(i => i.productId === itemProductId && i.variantId === itemVariantId)?.qty || 0;
    if (existingQty + itemQty > availStock) {
      const reserved = Number(variant.reservedQty) || 0;
      setError(`Only ${availStock} available for "${prod.name}" (${reserved} reserved for pre-orders).`);
      return;
    }

    // Check duplicate item
    const duplicateIdx = orderItems.findIndex(i => i.productId === itemProductId && i.variantId === itemVariantId);
    if (duplicateIdx >= 0) {
      const updated = [...orderItems];
      updated[duplicateIdx] = {
        ...updated[duplicateIdx],
        qty: updated[duplicateIdx].qty + itemQty,
        ...(updated[duplicateIdx].costPrice === undefined ? { costPrice: resolveVariantCostPrice(prod, variant) } : {}),
        ...(variant.variantSku && !updated[duplicateIdx].variantSku ? { variantSku: variant.variantSku } : {}),
      };
      setOrderItems(updated);
    } else {
      const newItem: OrderItem = {
        productId: itemProductId,
        variantId: itemVariantId,
        ...(variant.variantSku ? { variantSku: variant.variantSku } : {}),
        productName: prod.name,
        variantLabel: formatVariantLabel(variant),
        qty: itemQty,
        unitPrice: itemPrice,
        costPrice: resolveVariantCostPrice(prod, variant),
      };
      setOrderItems([...orderItems, newItem]);
    }

    // Reset picker
    setItemProductId('');
    setItemVariantId('');
    setItemQty(1);
    setItemPrice(0);
  };

  const handleRemoveItem = (idx: number) => {
    setOrderItems(orderItems.filter((_, i) => i !== idx));
  };

  const calculateSubtotal = () => {
    return roundMoney2(
      orderItems.reduce(
        (acc, item) => roundMoney2(acc + roundMoney2((Number(item.qty) || 0) * (Number(item.unitPrice) || 0))),
        0
      )
    );
  };

  // Sync Payment Method and Status
  const orderSubtotal = calculateSubtotal();
  const orderDiscountVal = Math.max(0, roundMoney2(Number(orderDiscount) || 0));
  const orderShippingVal = Math.max(0, roundMoney2(Number(orderShippingCharge) || 0));
  const orderTotal = Math.max(0, roundMoney2(orderSubtotal - orderDiscountVal + orderShippingVal));
  useEffect(() => {
    if (orderPaymentStatus === 'Paid') {
      setOrderAmountPaid(orderTotal);
    } else if (orderPaymentStatus === 'Due') {
      setOrderAmountPaid(0);
    }
  }, [orderPaymentStatus, orderTotal]);

  const handlePlaceOrderSubmit = async () => {
    if (!hasManageOrders) {
      setError('You do not have permission to place orders.');
      return;
    }

    setError('');
    setSuccess('');
    setSubmitting(true);

    try {
      const normalizedOrderBrand = normalizeSubBrandCode(orderSubBrand);
      if (!normalizedOrderBrand || isLegacySatCode(normalizedOrderBrand) || !isActiveSellingSubBrandCode(normalizedOrderBrand, subBrands, companySettings)) {
        setError('Sky Automation Tech (SAT) is the parent/importer company and cannot sell to customers. Please select an active selling sub-brand.');
        setWizardStep(2);
        setSubmitting(false);
        return;
      }

      let finalCustomerId = selectedCustomerId;

      // 1. Save customer if new
      if (isNewCustomer) {
        if (!custName.trim()) {
          setError('Full Name is required for new customer.');
          setWizardStep(1);
          setSubmitting(false);
          return;
        }
        if (!validateBdPhone(custPhone)) {
          setError('Invalid Bangladesh Phone Number.');
          setWizardStep(1);
          setSubmitting(false);
          return;
        }

        // Duplicate check
        const existing = customers.find(c => c.phone.trim() === custPhone.trim());
        if (existing) {
          finalCustomerId = existing.id;
        } else {
          const cleanCustBrand = normalizeSubBrandCode(custSubBrand);
          const safeCustBrand = cleanCustBrand && !isLegacySatCode(cleanCustBrand) ? cleanCustBrand : normalizedOrderBrand;
          const newCustPayload = {
            name: custName.trim(),
            phone: custPhone.trim(),
            address: custAddress.trim() || undefined,
            subBrand: safeCustBrand || undefined,
            brandIds: safeCustBrand ? [safeCustBrand] : [],
            notes: custNotes.trim() || undefined,
            totalOrders: 0,
            lifetimeValue: 0,
            createdAt: Date.now()
          };
          finalCustomerId = await addCustomer(newCustPayload);
        }
      }

      if (!finalCustomerId) {
        setError('No valid customer associated with order.');
        setWizardStep(1);
        setSubmitting(false);
        return;
      }

      if (orderItems.length === 0) {
        setError('Order must contain at least one catalog item.');
        setWizardStep(3);
        setSubmitting(false);
        return;
      }

      // Calculate final due with consistent 2-decimal rounding
      const finalDiscount = Math.max(0, roundMoney2(Number(orderDiscount) || 0));
      const finalShipping = Math.max(0, roundMoney2(Number(orderShippingCharge) || 0));
      const finalTotal = Math.max(0, roundMoney2(orderSubtotal - finalDiscount + finalShipping));
      const finalPaid = Math.max(0, roundMoney2(Number(orderAmountPaid) || 0));
      const finalDue = Math.max(0, roundMoney2(finalTotal - finalPaid));

      // Create Order document
      const orderPayload: Omit<Order, 'id'> = {
        customerId: finalCustomerId,
        customerName: custName.trim() || 'Unknown',
        customerPhone: custPhone.trim() || 'No Phone',
        subBrand: normalizedOrderBrand,
        subBrandId: normalizedOrderBrand,
        salesChannel: orderSalesChannel,
        items: orderItems,
        discountAmount: finalDiscount,
        shippingCharge: finalShipping,
        totalAmount: finalTotal,
        courier: orderCourier,
        courierTrackingNumber: '',
        paymentMethod: orderPaymentMethod,
        paymentStatus: orderPaymentStatus,
        amountPaid: finalPaid,
        amountDue: finalDue,
        status: 'Pending',
        statusHistory: [
          {
            status: 'Pending',
            timestamp: Date.now(),
            changedBy: user?.name || user?.email || 'Operator'
          }
        ],
        deliveryAddress: deliveryAddress.trim() || custAddress.trim() || 'No Address',
        notes: orderNotes.trim() || undefined,
        createdBy: user?.name || user?.email || 'Operator',
        createdAt: Date.now()
      };

      const newOrderId = await addOrder(orderPayload);
      
      // Trigger fast incremental update of customer statistics (no extra collection scan)
      await recalculateCustomerStats(finalCustomerId, { orderDelta: 1, ltvDelta: finalTotal });

      const createdOrder: Order = { id: newOrderId, ...orderPayload };
      setOrders(prev => [createdOrder, ...prev]);
      setCustomers(prev => prev.map(c => c.id === finalCustomerId ? {
        ...c,
        totalOrders: (c.totalOrders || 0) + 1,
        lifetimeValue: roundMoney2((c.lifetimeValue || 0) + finalTotal),
      } : c));

      setSuccess(`Order #${newOrderId.substring(0, 8).toUpperCase()} placed successfully!`);
      setShowCreateModal(false);
      resetWizard();
    } catch (err: any) {
      console.error('OrderManagement: Create order failed:', err);
      const errMsg = err?.message || 'Failed to record order inside Firestore database.';
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdvanceStatus = async (targetStatus: OrderStatus) => {
    if (!selectedOrder) return;
    if (!hasManageOrders) {
      setError('You do not have permission to modify order status.');
      return;
    }

    if (
      targetStatus === 'Delivered' &&
      selectedOrder.source === 'pre_order' &&
      (Number(selectedOrder.amountDue) || 0) > 0
    ) {
      if (!isAdminOrSuper) {
        setError(`Cannot mark converted Pre-Order (${selectedOrder.preOrderNumber || 'PO'}) as Delivered while ৳${Number(selectedOrder.amountDue).toLocaleString()} is due. Collect due via Due Payments first or ask an Admin to override.`);
        return;
      }
      setDeliveryOverrideModal({ open: true, reason: '' });
      return;
    }

    const confirmMsg = `Are you sure you want to transition order status from "${selectedOrder.status}" to "${targetStatus}"?`;

    setConfirmDialog({
      isOpen: true,
      title: "Transition Order Status",
      message: confirmMsg,
      onConfirm: async () => {
        setConfirmDialog(null);
        setError('');
        setSuccess('');
        setSubmitting(true);

        try {
          const oldStatus = selectedOrder.status;
          
          const updatedStatusHistory: OrderStatusHistory[] = [
            ...selectedOrder.statusHistory,
            {
              status: targetStatus,
              timestamp: Date.now(),
              changedBy: user?.name || user?.email || 'System'
            }
          ];

          const trackingUpdate: Partial<Order> = {};
          if (targetStatus === 'Shipped' && trackingNumberForm.trim()) {
            trackingUpdate.courierTrackingNumber = trackingNumberForm.trim();
          }

          const updatedOrder: Order = {
            ...selectedOrder,
            status: targetStatus,
            statusHistory: updatedStatusHistory,
            ...trackingUpdate
          };

          // Calls the transactional status machine & stock deduct helper!
          await updateOrderAndHandleStock(
            selectedOrder.id, 
            updatedOrder, 
            oldStatus, 
            user?.id || 'sys', 
            user?.name || 'Operator'
          );

          // Recalculate customer LTV in case status changed to/from Returned/Cancelled
          await recalculateCustomerStats(selectedOrder.customerId);

          setSuccess(`Order successfully moved to "${targetStatus}"!`);
          setSelectedOrder(updatedOrder);
          setOrders(prev => prev.map(o => o.id === updatedOrder.id ? updatedOrder : o));
          setEditingTracking(false);
        } catch (err: any) {
          console.error('OrderManagement: Status advance failed:', err);
          const errMsg = err?.message || `Could not perform transactional state change: ${err}`;
          setError(errMsg);
          showToast(errMsg, 'error');
        } finally {
          setSubmitting(false);
        }
      }
    });
  };

  const handleSaveTrackingNumber = async () => {
    if (!selectedOrder) return;
    try {
      setSubmitting(true);
      const updatedOrder: Order = {
        ...selectedOrder,
        courierTrackingNumber: trackingNumberForm.trim()
      };
      
      await updateOrderAndHandleStock(
        selectedOrder.id, 
        updatedOrder, 
        selectedOrder.status, 
        user?.id || 'sys', 
        user?.name || 'Operator'
      );
      
      setSelectedOrder(updatedOrder);
      setOrders(prev => prev.map(o => o.id === updatedOrder.id ? updatedOrder : o));
      setEditingTracking(false);
      setSuccess('Tracking number updated successfully!');
    } catch (err) {
      console.error(err);
      setError('Failed to update tracking details.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteOrderClick = async (orderId: string) => {
    if (!isSuperAdmin) {
      setError('Only Superadmins can delete order records.');
      return;
    }

    setConfirmDialog({
      isOpen: true,
      title: "Delete Order Permanently",
      message: "CRITICAL: Are you sure you want to delete this order document permanently? This cannot be undone.",
      onConfirm: async () => {
        setConfirmDialog(null);
        try {
          setSubmitting(true);
          const targetOrder = orders.find(o => o.id === orderId);
          await deleteOrder(orderId);
          if (targetOrder) {
            await recalculateCustomerStats(targetOrder.customerId);
          }
          setSelectedOrder(null);
          setOrders(prev => prev.filter(o => o.id !== orderId));
          setSuccess('Order document permanently deleted.');
        } catch (err: any) {
          console.error(err);
          setError(`Failed to delete order: ${err.message || err}`);
        } finally {
          setSubmitting(false);
        }
      }
    });
  };

  const handleManualGenerateInvoice = async () => {
    if (!selectedOrder) return;
    setInvoiceGenerating(true);
    setError('');
    setSuccess('');
    try {
      const invId = await generateInvoiceForOrder(selectedOrder.id, user?.id || 'sys');
      setSuccess(`Invoice successfully generated!`);
      // Update local state
      const updatedOrder = { ...selectedOrder, invoiceId: invId };
      setSelectedOrder(updatedOrder);
      // Update list
      setOrders(prev => prev.map(o => o.id === selectedOrder.id ? updatedOrder : o));
    } catch (err: any) {
      console.error('Error manually generating invoice:', err);
      setError('Failed to generate invoice.');
    } finally {
      setInvoiceGenerating(false);
    }
  };

  const handleRecordPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder) return;
    
    const amt = roundMoney2(parseFloat(paymentAmount));
    if (isNaN(amt) || amt <= 0) {
      setError('Please enter a valid positive payment amount.');
      return;
    }
    
    const currentOrderDue = roundMoney2(selectedOrder.amountDue || 0);
    if (amt > currentOrderDue) {
      setError(`Amount exceeds the order's remaining due of ৳${currentOrderDue.toLocaleString()}.`);
      return;
    }
    
    setPaymentSubmitting(true);
    setError('');
    setSuccess('');
    try {
      await recordOrderPayment(
        selectedOrder.id,
        amt,
        paymentMethod,
        user?.id || 'sys',
        user?.name || 'Operator'
      );
      
      setSuccess(`Successfully recorded payment of ৳${amt.toLocaleString()} via ${paymentMethod}!`);
      
      // Update local state
      const newPaid = roundMoney2((selectedOrder.amountPaid || 0) + amt);
      const newDue = Math.max(0, roundMoney2((selectedOrder.totalAmount || 0) - newPaid));
      const newStatus = newDue <= 0 ? 'Paid' : 'Partial';
      
      const newHistoryEntry = {
        amount: amt,
        method: paymentMethod,
        date: Date.now(),
        recordedBy: user?.name || 'Operator'
      };
      
      const updatedOrder: Order = {
        ...selectedOrder,
        amountPaid: newPaid,
        amountDue: newDue,
        paymentStatus: newStatus as any,
        paymentHistory: [...(selectedOrder.paymentHistory || []), newHistoryEntry]
      };
      
      setSelectedOrder(updatedOrder);
      setOrders(prev => prev.map(o => o.id === selectedOrder.id ? updatedOrder : o));
      setShowPaymentModal(false);
      setPaymentAmount('');
      showToast(`Recorded payment of ৳${amt.toLocaleString()} via ${paymentMethod}.`, 'success');
    } catch (err: any) {
      console.error('Error recording payment on order:', err);
      const errMsg = err?.message || 'Failed to record payment.';
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setPaymentSubmitting(false);
    }
  };

  const [paymentToDelete, setPaymentToDelete] = useState<{
    orderId: string;
    index: number;
    amount: number;
    method: string;
  } | null>(null);

  const handleDeletePaymentEntry = async (index: number, ph: { amount: number; method: string }) => {
    if (!selectedOrder) return;
    setDeletePaymentOverdraftReason('');
    setPaymentToDelete({
      orderId: selectedOrder.id,
      index,
      amount: ph.amount,
      method: ph.method
    });
  };

  const handleConfirmDeletePaymentEntry = async () => {
    if (!paymentToDelete || !selectedOrder) return;
    try {
      const updated = await deleteOrderPayment(
        paymentToDelete.orderId,
        paymentToDelete.index,
        deletePaymentOverdraftReason.trim()
          ? { overdraftOverrideReason: deletePaymentOverdraftReason.trim() }
          : undefined
      );
      setSelectedOrder(updated);
      setOrders(prev => prev.map(o => o.id === updated.id ? updated : o));
      setPaymentToDelete(null);
      setDeletePaymentOverdraftReason('');
      showToast(`Payment entry of ৳${paymentToDelete.amount.toLocaleString()} reversed.`, 'success');
    } catch (err: any) {
      console.error('Error deleting payment entry:', err);
      const errMsg = err?.message || `Failed to delete payment entry: ${err}`;
      setError(errMsg);
      showToast(errMsg, 'error');
    }
  };

  const loadFinanceAccountsIfSuper = async (): Promise<FinAccount[]> => {
    if (!isSuperAdmin) return [];
    if (finAccounts.length > 0) return finAccounts;
    const loaded = await getFinAccounts();
    const activeOnes = loaded.filter((a) => a.active && a.id !== 'cash_in_hand');
    setFinAccounts(activeOnes);
    return activeOnes;
  };

  const openPayCourierModal = async () => {
    if (!selectedOrder || !isSuperAdmin) return;
    const calc = computeStaffCourierDue(selectedOrder);
    const suggested =
      calc.courierShortfallPayable > 0
        ? calc.courierShortfallPayable
        : calc.courierFeeActual || calc.deliveryChargeBilled || 0;
    setPayCourierFeeInput(suggested > 0 ? String(suggested) : '');
    setPayCourierDate(getDhakaIsoDate());
    setPayCourierNote('');
    setPayCourierOverdraftReason('');
    setPayCourierModalOpen(true);
    try {
      const accs = await loadFinanceAccountsIfSuper();
      if (accs.length > 0 && !accs.some((a) => a.id === payCourierAccountId)) {
        setPayCourierAccountId(accs[0].id);
      }
    } catch (err: any) {
      showToast(err?.message || 'Could not load Finance accounts.', 'error');
    }
  };

  const handleSubmitPayCourierFee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder || !user) return;
    const feeVal = parseFloat(payCourierFeeInput);
    if (isNaN(feeVal) || feeVal <= 0) {
      showToast('Enter a valid positive courier fee amount.', 'error');
      return;
    }
    setPayCourierSubmitting(true);
    setError('');
    try {
      await recordOrderPayCourierFeeTransaction(
        {
          orderId: selectedOrder.id,
          courierFeeActual: feeVal,
          paymentAccountId: payCourierAccountId,
          date: payCourierDate,
          note: payCourierNote,
          overdraftOverrideReason: payCourierOverdraftReason.trim() || undefined,
        },
        user
      );
      const updated: Order = {
        ...selectedOrder,
        courierFeeActual: feeVal,
        courierFeePaid: feeVal,
        courierFeePaidAccountId: payCourierAccountId,
      };
      setSelectedOrder(updated);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      setPayCourierModalOpen(false);
      showToast(`Paid courier fee ৳${feeVal.toFixed(2)} for Order #${selectedOrder.id.substring(0, 8).toUpperCase()}.`, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to pay courier fee.';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setPayCourierSubmitting(false);
    }
  };

  const openReturnCostModal = async () => {
    if (!selectedOrder || !isSuperAdmin) return;
    const calc = computeStaffCourierDue(selectedOrder);
    setReturnCostAmount(calc.courierFeeActual > 0 ? String(calc.courierFeeActual) : '');
    setReturnCostAccountId('courier_payable');
    setReturnCostDate(getDhakaIsoDate());
    setReturnCostNote('');
    setReturnCostOverdraftReason('');
    setReturnCostModalOpen(true);
    try {
      await loadFinanceAccountsIfSuper();
    } catch (err: any) {
      showToast(err?.message || 'Could not load Finance accounts.', 'error');
    }
  };

  const handleSubmitReturnCost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder || !user) return;
    const amtVal = parseFloat(returnCostAmount);
    if (isNaN(amtVal) || amtVal <= 0) {
      showToast('Enter a valid positive return courier cost.', 'error');
      return;
    }
    setReturnCostSubmitting(true);
    setError('');
    try {
      const accountIdOrNull = returnCostAccountId === 'courier_payable' ? null : returnCostAccountId;
      await recordOrderReturnCourierCostTransaction(
        {
          orderId: selectedOrder.id,
          amount: amtVal,
          paymentAccountId: accountIdOrNull,
          date: returnCostDate,
          note: returnCostNote,
          overdraftOverrideReason: returnCostOverdraftReason.trim() || undefined,
        },
        user
      );
      const updated: Order = {
        ...selectedOrder,
        returnCourierCost: amtVal,
        returnCourierCostAccountId: returnCostAccountId,
      };
      setSelectedOrder(updated);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      setReturnCostModalOpen(false);
      showToast(`Recorded return courier cost ৳${amtVal.toFixed(2)}.`, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to post return courier cost.';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setReturnCostSubmitting(false);
    }
  };

  const handleManualPostOrderToFinance = async () => {
    if (!selectedOrder || !user || !isSuperAdmin) return;
    setManualPostingOrder(true);
    setError('');
    try {
      const res = await manualPostOrderToFinanceTransaction({ orderId: selectedOrder.id }, user);
      if (res.postedEntries.length === 0) {
        showToast('Order ledger entries are already up to date (or status has not reached recognition point yet).', 'info');
      } else {
        showToast(`Posted ${res.postedEntries.length} ledger entry(ies) for Order #${selectedOrder.id.substring(0, 8).toUpperCase()}.`, 'success');
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to post order to Finance ledger.';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setManualPostingOrder(false);
    }
  };

  // Open Full Order Edit Modal
  const handleOpenEditModal = (order: Order) => {
    setEditingOrder(order);
    setEditCustomerName(order.customerName || '');
    setEditCustomerPhone(order.customerPhone || '');
    setEditDeliveryAddress(order.deliveryAddress || '');
    setEditSubBrand(order.subBrand || defaultSellingSubBrand);
    setEditSalesChannel(order.salesChannel || 'Direct/WhatsApp');
    setEditCourier(order.courier || 'CarryBee (Inside Dhaka)');
    setEditCourierTrackingNumber(order.courierTrackingNumber || '');
    setEditOrderNotes(order.notes || '');
    setEditItems((order.items || []).map(i => ({ ...i })));
    setEditShippingCharge(String(order.shippingCharge ?? 0));
    setEditDiscountAmount(String(order.discountAmount ?? 0));
    setEditAmountPaid(String(order.amountPaid ?? 0));
    setEditPaymentMethod(order.paymentMethod || 'Cash');
    setEditPaymentStatus(order.paymentStatus || 'Due');

    // Reset item selector
    setEditAddItemProductId('');
    setEditAddItemVariantId('');
    setEditAddItemPrice(0);
    setEditAddItemQty(1);

    setError('');
    setSuccess('');
    setShowEditModal(true);
  };

  const handleUpdateEditItemQty = (index: number, newQty: number) => {
    if (editingOrder?.source === 'pre_order') return;
    if (newQty < 1) return;
    const item = editItems[index];
    const prod = products.find(p => p.id === item.productId);
    const variant = prod?.variants?.find(v => v.id === item.variantId);
    if (prod && variant) {
      const origQty = editingOrder?.items?.find(i => i.productId === item.productId && i.variantId === item.variantId)?.qty || 0;
      const alreadyDeducted = editingOrder && editingOrder.status !== 'Pending' && editingOrder.status !== 'Returned/Cancelled' ? origQty : 0;
      const maxAllowed = getVariantAvailableStock(variant) + alreadyDeducted;
      if (newQty > maxAllowed) {
        setError(`Only ${maxAllowed} unit(s) available for ${item.productName} (${Number(variant.reservedQty) || 0} reserved for pre-orders).`);
        return;
      }
    }
    setEditItems(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], qty: newQty };
      return updated;
    });
  };

  const handleUpdateEditItemPrice = (index: number, newPrice: number) => {
    if (editingOrder?.source === 'pre_order') return;
    if (isNaN(newPrice) || newPrice < 0) return;
    setEditItems(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], unitPrice: newPrice };
      return updated;
    });
  };

  const handleRemoveEditItem = (index: number) => {
    if (editingOrder?.source === 'pre_order') return;
    if (editItems.length <= 1) {
      setError('An order must have at least 1 line item.');
      return;
    }
    setEditItems(prev => prev.filter((_, i) => i !== index));
  };

  const handleAddEditItemToOrder = () => {
    if (editingOrder?.source === 'pre_order') return;
    if (!editAddItemProductId || !editAddItemVariantId) {
      setError('Please select a product and variant to add.');
      return;
    }
    const prod = products.find(p => p.id === editAddItemProductId);
    const variant = prod?.variants.find(v => v.id === editAddItemVariantId);
    if (!prod || !variant) return;

    const existingQty = editItems.find(i => i.productId === editAddItemProductId && i.variantId === editAddItemVariantId)?.qty || 0;
    const origQty = editingOrder?.items?.find(i => i.productId === editAddItemProductId && i.variantId === editAddItemVariantId)?.qty || 0;
    const alreadyDeducted = editingOrder && editingOrder.status !== 'Pending' && editingOrder.status !== 'Returned/Cancelled' ? origQty : 0;
    const maxAllowed = getVariantAvailableStock(variant) + alreadyDeducted;
    if (existingQty + (editAddItemQty || 1) > maxAllowed) {
      setError(`Only ${maxAllowed} available for "${prod.name}" (${Number(variant.reservedQty) || 0} reserved for pre-orders).`);
      return;
    }

    const existingIdx = editItems.findIndex(i => i.productId === editAddItemProductId && i.variantId === editAddItemVariantId);
    if (existingIdx >= 0) {
      setEditItems(prev => {
        const updated = [...prev];
        updated[existingIdx] = {
          ...updated[existingIdx],
          qty: updated[existingIdx].qty + (editAddItemQty || 1),
          unitPrice: editAddItemPrice > 0 ? editAddItemPrice : updated[existingIdx].unitPrice,
          ...(updated[existingIdx].costPrice === undefined ? { costPrice: resolveVariantCostPrice(prod, variant) } : {}),
          ...(variant.variantSku && !updated[existingIdx].variantSku ? { variantSku: variant.variantSku } : {}),
        };
        return updated;
      });
    } else {
      const newItem: OrderItem = {
        productId: editAddItemProductId,
        variantId: editAddItemVariantId,
        ...(variant.variantSku ? { variantSku: variant.variantSku } : {}),
        productName: prod.name,
        variantLabel: formatVariantLabel(variant),
        qty: editAddItemQty || 1,
        unitPrice: editAddItemPrice,
        costPrice: resolveVariantCostPrice(prod, variant),
      };
      setEditItems(prev => [...prev, newItem]);
    }

    // Reset item selector
    setEditAddItemProductId('');
    setEditAddItemVariantId('');
    setEditAddItemPrice(0);
    setEditAddItemQty(1);
    setError('');
  };

  const handleSaveEditedOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrder) return;
    if (editItems.length === 0) {
      setError('The order must contain at least 1 item.');
      return;
    }
    if (!editCustomerName.trim()) {
      setError('Customer name is required.');
      return;
    }
    if (!editCustomerPhone.trim()) {
      setError('Customer phone number is required.');
      return;
    }

    setSubmitting(true);
    setError('');
    setSuccess('');

    try {
      const isConvertedPreOrder = editingOrder.source === 'pre_order';
      const finalItems = isConvertedPreOrder ? editingOrder.items : editItems;
      const subtotal = roundMoney2(
        finalItems.reduce(
          (acc, it) => roundMoney2(acc + roundMoney2(Number(it.unitPrice || 0) * Number(it.qty || 1))),
          0
        )
      );
      const ship = roundMoney2(isConvertedPreOrder ? Number(editingOrder.shippingCharge ?? 0) : (parseFloat(editShippingCharge) || 0));
      const disc = roundMoney2(isConvertedPreOrder ? Number(editingOrder.discountAmount ?? 0) : (parseFloat(editDiscountAmount) || 0));
      const paid = roundMoney2(isConvertedPreOrder ? Number(editingOrder.amountPaid ?? 0) : (parseFloat(editAmountPaid) || 0));
      const totalAmount = isConvertedPreOrder
        ? roundMoney2(Number(editingOrder.totalAmount ?? Math.max(0, roundMoney2(subtotal + ship - disc))))
        : Math.max(0, roundMoney2(subtotal + ship - disc));
      const amountDue = Math.max(0, roundMoney2(totalAmount - paid));

      let finalPaymentStatus: PaymentStatus = editPaymentStatus;
      if (amountDue === 0 && totalAmount > 0) {
        finalPaymentStatus = 'Paid';
      } else if (paid > 0 && amountDue > 0) {
        finalPaymentStatus = 'Partial';
      } else if (paid === 0) {
        finalPaymentStatus = 'Due';
      }

      const cleanEditBrand = normalizeSubBrandCode(editSubBrand);
      if (cleanEditBrand && isLegacySatCode(cleanEditBrand) && !isLegacySatCode(editingOrder.subBrand)) {
        setError('Cannot reassign an order to Sky Automation Tech (SAT). Please choose an active selling sub-brand.');
        setSubmitting(false);
        return;
      }

      const updated = await updateOrderFullDetails(
        editingOrder.id,
        {
          customerName: editCustomerName.trim(),
          customerPhone: editCustomerPhone.trim(),
          deliveryAddress: editDeliveryAddress.trim(),
          subBrand: cleanEditBrand || editingOrder.subBrand,
          subBrandId: cleanEditBrand || editingOrder.subBrand,
          salesChannel: editSalesChannel,
          courier: editCourier,
          courierTrackingNumber: editCourierTrackingNumber.trim(),
          notes: editOrderNotes.trim(),
          items: finalItems,
          discountAmount: disc,
          shippingCharge: ship,
          totalAmount,
          amountPaid: paid,
          amountDue,
          paymentStatus: finalPaymentStatus,
          paymentMethod: isConvertedPreOrder ? editingOrder.paymentMethod : editPaymentMethod
        },
        user?.id || 'sys',
        user?.name || 'Operator'
      );

      if (editingOrder.customerId) {
        await recalculateCustomerStats(editingOrder.customerId);
      }

      setSuccess(`Order #${editingOrder.id.substring(0, 8).toUpperCase()} updated successfully!`);
      setSelectedOrder(updated);
      setOrders(prev => prev.map(o => o.id === updated.id ? updated : o));
      setShowEditModal(false);
      setEditingOrder(null);
    } catch (err: any) {
      console.error('Error updating order:', err);
      const errMsg = `Failed to update order: ${err?.message || err}`;
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const resetWizard = () => {
    setWizardStep(1);
    setIsNewCustomer(false);
    setSelectedCustomerId('');
    setCustomerSearch('');
    setCustName('');
    setCustPhone('');
    setCustAddress('');
    setCustSubBrand('');
    setCustNotes('');
    
    setOrderSubBrand(resolveDefaultSellingSubBrand({ globalBrandFilter, user, subBrands, companySettings }));
    setOrderSalesChannel('Direct/WhatsApp');
    setOrderCourier('CarryBee (Inside Dhaka)');
    setDeliveryAddress('');
    setOrderNotes('');

    setOrderItems([]);
    setItemProductId('');
    setItemVariantId('');
    setItemQty(1);
    setItemPrice(0);

    setOrderPaymentMethod('Cash');
    setOrderPaymentStatus('Due');
    setOrderAmountPaid(0);
    setOrderDiscount('');
    setOrderShippingCharge('');
  };

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => {
      map.set(p.id, p);
    });
    return map;
  }, [products]);

  const resolveOrderItemUnitCost = (item: OrderItem): number => {
    if (item.costPrice !== undefined && item.costPrice !== null && !Number.isNaN(Number(item.costPrice))) {
      return Number(item.costPrice);
    }
    const prod = productMap.get(item.productId);
    const variant = resolveVariantByOrderItem(prod, item.variantId);
    return resolveVariantCostPrice(prod, variant);
  };

  // Filters
  const filteredOrders = useMemo(() => orders.filter(order => {
    // 1. Sub brand access (Admins/SuperAdmins see all)
    if (!isAdminOrSuper && order.subBrand && !allowedBrandIds.includes(order.subBrand)) {
      return false;
    }

    // 2. Global Brand Filter
    if (!matchesGlobalBrandFilter(order.subBrand, globalBrandFilter)) return false;

    // 3. State filters
    if (statusFilter && order.status !== statusFilter) return false;
    if (subBrandFilter) {
      if (subBrandFilter === 'LEGACY_SAT') {
        if (!isLegacySatCode(order.subBrand)) return false;
      } else if (order.subBrand !== subBrandFilter) {
        return false;
      }
    }
    if (salesChannelFilter && order.salesChannel !== salesChannelFilter) return false;
    if (courierFilter && order.courier !== courierFilter) return false;
    if (paymentStatusFilter && order.paymentStatus !== paymentStatusFilter) return false;

    // 4. Search query (debounced)
    if (debouncedSearch.trim() !== '') {
      const q = debouncedSearch.toLowerCase();
      const matchCust = (order.customerName || '').toLowerCase().includes(q) || (order.customerPhone || '').includes(q);
      const matchId = (order.id || '').toLowerCase().includes(q);
      if (!matchCust && !matchId) return false;
    }

    return true;
  }), [orders, isAdminOrSuper, allowedBrandIds, globalBrandFilter, statusFilter, subBrandFilter, salesChannelFilter, courierFilter, paymentStatusFilter, debouncedSearch]);

  const totalPages = pageSizeChoice === 'all' ? 1 : Math.max(1, Math.ceil(filteredOrders.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedOrders = useMemo(() => {
    if (pageSizeChoice === 'all') return filteredOrders;
    const start = (safePage - 1) * pageSize;
    return filteredOrders.slice(start, start + pageSize);
  }, [filteredOrders, safePage, pageSize, pageSizeChoice]);

  const vOrders = useVirtualRows({
    itemCount: paginatedOrders.length,
    rowHeight: 58,
    overscan: 8,
    threshold: 80,
  });
  const renderedOrders = vOrders.isVirtualized
    ? paginatedOrders.slice(vOrders.startIndex, vOrders.endIndex)
    : paginatedOrders;

  return (
    <div className="sm-page-enter space-y-6">
      {/* Page Title */}
      <div className="sm-glass-card rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <span className="text-xs font-mono font-bold text-gold-400 uppercase tracking-widest">Courier & Fulfillment Pipeline</span>
          <h1 className="text-2xl font-black text-[var(--color-text-primary)] font-sans uppercase tracking-tight mt-0.5">Order Desk</h1>
          <p className="text-sm text-[var(--color-text-muted)] mt-1">
            Track customer sales channels, payments status, courier tracking dispatches, and trigger real-time stock counts.
          </p>
        </div>

        {hasManageOrders && (
          <button
            onClick={() => {
              resetWizard();
              setShowCreateModal(true);
            }}
            className="sm-btn-press inline-flex items-center justify-center gap-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black text-sm uppercase tracking-wider py-2.5 px-5 rounded-xl shadow-md transition-all cursor-pointer shrink-0"
          >
            <Plus size={15} />
            Create Sales Order
          </button>
        )}
      </div>

      {/* Notifications */}
      {error && (
        <div className="bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] p-4 rounded-2xl text-sm flex items-center gap-2.5 animate-fade-in">
          <AlertCircle size={16} className="flex-shrink-0" />
          <span className="font-semibold flex-1">{error}</span>
          <button type="button" onClick={() => setError('')} className="hover:opacity-70 cursor-pointer"><X size={14} /></button>
        </div>
      )}
      {success && (
        <div className="bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] p-4 rounded-2xl text-sm flex items-center gap-2.5 animate-fade-in">
          <CheckCircle size={16} className="flex-shrink-0" />
          <span className="font-semibold flex-1">{success}</span>
          <button type="button" onClick={() => setSuccess('')} className="hover:opacity-70 cursor-pointer"><X size={14} /></button>
        </div>
      )}

      {/* Grid Dashboard */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 items-start">
        
        {/* Filters and List - spans 3 cols */}
        <div className="lg:col-span-3 space-y-4">
          
          {/* Filtering Drawer / Form Row */}
          <div className="sm-glass-card p-4 rounded-3xl space-y-3">
            <div className="flex flex-col sm:flex-row gap-3 items-center">
              <div className="relative w-full sm:flex-1">
                <Search className="absolute left-3.5 top-2.5 text-[var(--color-text-muted)]" size={16} />
                <input
                  type="text"
                  placeholder="Search orders by customer name, phone, or Firestore UID..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 pl-10 pr-4 text-sm text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500 transition-colors"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="w-full sm:w-44 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 transition-colors"
              >
                <option value="">All Statuses</option>
                <option value="Pending">Pending</option>
                <option value="Confirmed">Confirmed</option>
                <option value="Packed">Packed</option>
                <option value="Shipped">Shipped</option>
                <option value="Delivered">Delivered</option>
                <option value="Returned/Cancelled">Returned/Cancelled</option>
              </select>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <select
                value={subBrandFilter}
                onChange={(e) => setSubBrandFilter(e.target.value)}
                className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              >
                <option value="">All Selling Brands</option>
                {filterBrandOptions.map(sb => (
                  <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode}){!sb.active ? ' (Inactive)' : ''}</option>
                ))}
                {isAdminOrSuper && <option value="LEGACY_SAT">Legacy (SAT)</option>}
              </select>

              <select
                value={salesChannelFilter}
                onChange={(e) => setSalesChannelFilter(e.target.value)}
                className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              >
                <option value="">Sales Channel</option>
                <option value="Facebook">Facebook</option>
                <option value="TikTok">TikTok</option>
                <option value="Instagram">Instagram</option>
                <option value="Daraz">Daraz</option>
                <option value="CartUp">CartUp</option>
                <option value="Packly">Packly</option>
                <option value="Direct/WhatsApp">Direct/WhatsApp</option>
              </select>

              <select
                value={courierFilter}
                onChange={(e) => setCourierFilter(e.target.value)}
                className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              >
                <option value="">Courier Desk</option>
                <option value="Steadfast (Outside Dhaka)">Steadfast (Outside)</option>
                <option value="CarryBee (Inside Dhaka)">CarryBee (Inside)</option>
                <option value="Paperfly">Paperfly</option>
                <option value="Hand to Hand">Hand to Hand</option>
              </select>

              <select
                value={paymentStatusFilter}
                onChange={(e) => setPaymentStatusFilter(e.target.value)}
                className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-sm text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              >
                <option value="">Payment Status</option>
                <option value="Paid">Paid</option>
                <option value="Due">Due</option>
                <option value="Partial">Partial</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-[var(--color-text-secondary)]">
              <span className="font-semibold text-[var(--color-text-muted)]">Date Range:</span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1 px-2.5 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              />
              <span className="text-[var(--color-text-muted)]">to</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1 px-2.5 text-xs text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              />
              {(dateFrom || dateTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setDateFrom('');
                    setDateTo('');
                  }}
                  className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)] text-xs font-semibold cursor-pointer transition-colors"
                >
                  Clear Dates
                </button>
              )}
            </div>
          </div>

          {/* Orders List Desk */}
          <div className="sm-glass-card rounded-3xl overflow-hidden">
            {loading ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3, 4, 5].map((n) => (
                  <div key={n} className="sm-skeleton h-14 w-full rounded-2xl" />
                ))}
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className="p-12 text-center text-[var(--color-text-muted)] flex flex-col items-center justify-center">
                <div className="w-14 h-14 rounded-2xl bg-[var(--color-surface-muted)]/70 border border-[var(--color-border-primary)] flex items-center justify-center mb-3">
                  <Package size={28} className="text-gold-400/70" />
                </div>
                <span className="text-sm font-mono uppercase tracking-wider font-bold text-[var(--color-text-secondary)]">No Orders Found</span>
                <p className="text-xs text-[var(--color-text-muted)] mt-1">
                  Adjust your search inputs or click "Create Sales Order" to start.
                </p>
              </div>
            ) : (
              <div
                ref={vOrders.containerRef}
                onScroll={vOrders.onScroll}
                className={`overflow-x-auto ${vOrders.isVirtualized ? 'max-h-[620px] overflow-y-auto' : ''}`}
              >
                <table className="w-full border-collapse text-left">
                  <thead className="sticky top-0 z-10 bg-[var(--color-table-header-bg)]/95 backdrop-blur-md">
                    <tr className="border-b border-[var(--color-border-primary)] text-xs font-black uppercase tracking-wider text-[var(--color-table-header-text)]">
                      <th className="py-3.5 px-4">Order UID & Date</th>
                      <th className="py-3.5 px-4">Client</th>
                      <th className="py-3.5 px-4 text-center">Brand</th>
                      <th className="py-3.5 px-4 text-center">Items</th>
                      <th className="py-3.5 px-4 text-right">Total (৳)</th>
                      <th className="py-3.5 px-4 text-center">Fulfillment</th>
                      <th className="py-3.5 px-4 text-center">Payment</th>
                      <th className="py-3.5 px-4"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-subtle)] text-sm">
                    {vOrders.isVirtualized && vOrders.topSpacerPx > 0 && (
                      <tr>
                        <td colSpan={8} style={{ height: `${vOrders.topSpacerPx}px`, padding: 0, border: 0 }} />
                      </tr>
                    )}
                    {renderedOrders.map((order, idx) => {
                      const itemCount = order.items.reduce((acc, i) => acc + i.qty, 0);
                      let totalCost = 0;
                      (order.items || []).forEach(it => {
                        totalCost = roundMoney2(totalCost + roundMoney2(resolveOrderItemUnitCost(it) * (Number(it.qty) || 1)));
                      });
                      const profit = roundMoney2((Number(order.totalAmount) || 0) - totalCost);
                      const isSelected = selectedOrder?.id === order.id;
                      return (
                        <tr
                          key={order.id}
                          style={{ animationDelay: `${Math.min(idx, 10) * 18}ms` }}
                          onClick={() => {
                            setSelectedOrder(order);
                            setTrackingNumberForm(order.courierTrackingNumber || '');
                            setEditingTracking(false);
                          }}
                          className={`sm-stagger-item hover:bg-[var(--color-table-row-hover)] transition-colors cursor-pointer ${
                            isSelected ? 'bg-gold-500/12 border-l-2 border-l-gold-500' : ''
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="flex flex-col gap-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className={`font-mono font-black uppercase ${isSelected ? 'text-gold-400' : 'text-[var(--color-text-primary)]'}`}>#{order.id.substring(0, 8)}</span>
                                {profit < 0 && (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-black bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] uppercase">
                                    Loss
                                  </span>
                                )}
                              </div>
                              <span className="text-xs text-[var(--color-text-muted)] font-mono">{new Date(order.createdAt).toLocaleDateString()}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-col gap-0.5">
                              <span className="font-semibold text-[var(--color-text-primary)]">{order.customerName}</span>
                              <span className="text-xs text-[var(--color-text-muted)] font-mono">{order.customerPhone}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-center">
                            {(() => {
                              const meta = formatBrandBadgeMeta(order.subBrand, subBrands, companySettings);
                              return (
                                <span
                                  style={meta.badgeStyle}
                                  className="inline-block text-[9px] font-mono font-black px-1.5 py-0.5 rounded-sm border"
                                >
                                  {meta.shortLabel}
                                </span>
                              );
                            })()}
                            {order.source === 'pre_order' && (
                              <div className="mt-1">
                                <span className="inline-block text-[9px] font-bold px-1.5 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                                  {order.preOrderNumber || 'PO'}
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center font-mono font-bold text-[var(--color-text-secondary)]">
                            {itemCount}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-black text-gold-400">
                            <div>৳{roundMoney2(order.totalAmount || 0).toLocaleString()}</div>
                            {(() => {
                              const courierCalc = computeStaffCourierDue(order);
                              if (!courierCalc.isOwnDelivery && courierCalc.codAmount > 0 && order.status !== 'Returned/Cancelled') {
                                return (
                                  <div className="text-[10px] font-bold text-[var(--color-info-text)] mt-0.5">
                                    Courier due: ৳{courierCalc.courierRemit.toLocaleString()}
                                  </div>
                                );
                              }
                              return null;
                            })()}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded-full border transition-colors ${
                              order.status === 'Delivered' ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]' :
                              order.status === 'Returned/Cancelled' ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]' :
                              order.status === 'Pending' ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]' :
                              'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]'
                            }`}>
                              {order.status === 'Pending' && <Clock size={10} />}
                              {order.status === 'Confirmed' && <Check size={10} />}
                              {order.status === 'Packed' && <Package size={10} />}
                              {order.status === 'Shipped' && <Truck size={10} />}
                              {order.status === 'Delivered' && <CheckCircle size={10} />}
                              {order.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full border transition-colors ${
                              order.paymentStatus === 'Paid' ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]' :
                              order.paymentStatus === 'Due' ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]' :
                              'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                            }`}>
                              {order.paymentStatus}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenEditModal(order);
                                }}
                                title="Edit Order Details & Prices"
                                className="sm-btn-press p-1.5 hover:bg-gold-500/15 text-[var(--color-text-muted)] hover:text-gold-400 rounded-lg transition-colors cursor-pointer"
                              >
                                <Edit size={14} />
                              </button>
                              <ChevronRight size={16} className={isSelected ? 'text-gold-400' : 'text-[var(--color-text-muted)]'} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {vOrders.isVirtualized && vOrders.bottomSpacerPx > 0 && (
                      <tr>
                        <td colSpan={8} style={{ height: `${vOrders.bottomSpacerPx}px`, padding: 0, border: 0 }} />
                      </tr>
                    )}
                  </tbody>
                </table>
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-[var(--color-border-primary)] bg-[var(--color-surface-muted)]/50 text-xs text-[var(--color-text-secondary)]">
                  <span>
                    Showing {pageSizeChoice === 'all' ? `1–${filteredOrders.length}` : `${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, filteredOrders.length)}`} of {filteredOrders.length} loaded
                    {totalOrdersCount > orders.length ? ` (${totalOrdersCount} total)` : ''}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={pageSizeChoice}
                      onChange={(e) => {
                        setPageSizeChoice(e.target.value as '25' | '100' | 'all');
                        setCurrentPage(1);
                      }}
                      className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-input-bg)] text-[var(--color-input-text)] text-xs font-semibold cursor-pointer"
                    >
                      <option value="25">25 / page</option>
                      <option value="100">100 / page</option>
                      <option value="all">All loaded</option>
                    </select>
                    {pageSizeChoice !== 'all' && (
                      <>
                        <button
                          type="button"
                          disabled={safePage <= 1}
                          onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                          className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer font-semibold hover:bg-[var(--color-surface-card-hover)] transition-colors"
                        >
                          Prev
                        </button>
                        <span className="font-mono font-bold text-[var(--color-text-primary)]">Page {safePage}/{totalPages}</span>
                        <button
                          type="button"
                          disabled={safePage >= totalPages}
                          onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                          className="px-2.5 py-1 rounded-lg border border-[var(--color-border-primary)] bg-[var(--color-surface-card)] text-[var(--color-text-primary)] disabled:opacity-40 cursor-pointer font-semibold hover:bg-[var(--color-surface-card-hover)] transition-colors"
                        >
                          Next
                        </button>
                      </>
                    )}
                    {hasMoreOrders && (
                      <button
                        type="button"
                        disabled={loadingMore}
                        onClick={handleLoadMoreOrders}
                        className="sm-btn-press px-3 py-1 rounded-lg bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-bold cursor-pointer disabled:opacity-50 transition-colors"
                      >
                        {loadingMore ? 'Loading...' : 'Load Older (+100)'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right 1 Column - Order Detail View & Status Machine */}
        <div className="lg:col-span-1">
          {selectedOrder ? (
            <div className="sm-glass-card rounded-3xl overflow-hidden space-y-5 animate-fade-in">
              
              {/* Header Details Card */}
              <div className="bg-[var(--color-surface-muted)]/75 border-b border-[var(--color-border-primary)] p-5 sm:p-6 space-y-4">
                <div className="flex justify-between items-start gap-2">
                  <div>
                    <span className="text-[10px] font-mono tracking-widest text-[var(--color-text-muted)] block uppercase">SALES RECORD</span>
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                      <h3 className="font-black font-sans text-base text-gold-400">#{selectedOrder.id.substring(0, 12).toUpperCase()}</h3>
                      {selectedOrder.source === 'pre_order' && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                          Pre-Order {selectedOrder.preOrderNumber || ''}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    {(() => {
                      let totalCost = 0;
                      (selectedOrder.items || []).forEach(it => {
                        totalCost = roundMoney2(totalCost + roundMoney2(resolveOrderItemUnitCost(it) * (Number(it.qty) || 1)));
                      });
                      const profit = roundMoney2((Number(selectedOrder.totalAmount) || 0) - totalCost);
                      return profit < 0 ? (
                        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-black bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border border-[var(--color-danger-border)] uppercase">
                          LOSS: -৳{Math.abs(profit).toLocaleString()}
                        </span>
                      ) : null;
                    })()}
                    <span className={`text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full border ${
                      selectedOrder.status === 'Delivered' ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]' :
                      selectedOrder.status === 'Returned/Cancelled' ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]' :
                      'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]'
                    }`}>
                      {selectedOrder.status.toUpperCase()}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 border-t border-[var(--color-border-primary)] pt-4 font-mono text-sm">
                  <div>
                    <span className="text-[10px] uppercase text-[var(--color-text-muted)] font-bold block">Grand Total</span>
                    <AnimatedNumber value={roundMoney2(selectedOrder.totalAmount || 0)} prefix="৳" className="text-base font-black text-[var(--color-text-primary)]" />
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-[var(--color-text-muted)] font-bold block">Status Paid</span>
                    <AnimatedNumber
                      value={roundMoney2(selectedOrder.amountPaid || 0)}
                      prefix="৳"
                      className={`text-base font-black ${roundMoney2(selectedOrder.amountDue || 0) === 0 ? 'text-[var(--color-success-text)]' : 'text-gold-400'}`}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleOpenEditModal(selectedOrder)}
                  className="sm-btn-press w-full py-2.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black text-xs uppercase tracking-wider rounded-xl shadow-xs flex items-center justify-center gap-1.5 cursor-pointer transition-all mt-2"
                >
                  <Edit size={14} /> Edit Order (অর্ডার ও প্রাইস এডিট)
                </button>
              </div>

              {/* Status transition Controls */}
              <div className="px-6 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-[var(--color-text-muted)] flex items-center gap-1.5 border-b border-[var(--color-border-primary)] pb-1.5">
                  <Activity size={13} className="text-gold-400" />
                  State Control Matrix
                </h4>

                {/* Pipeline Progression Buttons */}
                <div className="space-y-2">
                  {selectedOrder.status === 'Pending' && (
                    <button
                      onClick={() => handleAdvanceStatus('Confirmed')}
                      disabled={submitting}
                      className="sm-btn-press w-full py-2.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black text-xs uppercase tracking-wider rounded-xl shadow-xs transition-all cursor-pointer disabled:opacity-50"
                    >
                      Deduct Stock & Confirm Order
                    </button>
                  )}

                  {selectedOrder.status === 'Confirmed' && (
                    <button
                      onClick={() => handleAdvanceStatus('Packed')}
                      disabled={submitting}
                      className="sm-btn-press w-full py-2.5 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-gold-500/40 text-gold-400 font-bold text-xs uppercase tracking-wider rounded-xl cursor-pointer transition-colors disabled:opacity-50"
                    >
                      Mark as Packed
                    </button>
                  )}

                  {selectedOrder.status === 'Packed' && (
                    <button
                      onClick={() => handleAdvanceStatus('Shipped')}
                      disabled={submitting}
                      className="sm-btn-press w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl cursor-pointer transition-colors disabled:opacity-50"
                    >
                      Ready for Dispatch (Ship)
                    </button>
                  )}

                  {selectedOrder.status === 'Shipped' && (
                    <div className="space-y-2">
                      <button
                        onClick={() => handleAdvanceStatus('Delivered')}
                        disabled={submitting}
                        className="sm-btn-press w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl cursor-pointer transition-colors disabled:opacity-50"
                      >
                        Confirm Successful Delivery
                      </button>
                    </div>
                  )}

                  {/* Cancellation / Reversion option */}
                  {selectedOrder.status !== 'Returned/Cancelled' && selectedOrder.status !== 'Delivered' && (
                    <button
                      onClick={() => handleAdvanceStatus('Returned/Cancelled')}
                      disabled={submitting}
                      className="sm-btn-press w-full py-2 bg-[var(--color-danger-bg)] hover:bg-red-500/25 text-[var(--color-danger-text)] font-bold text-xs uppercase tracking-wide rounded-xl border border-[var(--color-danger-border)] cursor-pointer transition-colors disabled:opacity-50"
                    >
                      Cancel Sales Order (Restore Stock)
                    </button>
                  )}
                  
                  {selectedOrder.status === 'Delivered' && (
                    <button
                      onClick={() => handleAdvanceStatus('Returned/Cancelled')}
                      disabled={submitting}
                      className="sm-btn-press w-full py-2 bg-[var(--color-warning-bg)] hover:bg-amber-500/25 text-[var(--color-warning-text)] font-bold text-xs uppercase tracking-wide rounded-xl border border-[var(--color-warning-border)] cursor-pointer transition-colors disabled:opacity-50"
                    >
                      Return Delivered Goods (Restock)
                    </button>
                  )}
                </div>

                {/* Tracking Code Editor */}
                {['Shipped', 'Delivered'].includes(selectedOrder.status) && (
                  <div className="bg-[var(--color-surface-muted)]/55 p-3 rounded-2xl border border-[var(--color-border-primary)] space-y-2 text-sm">
                    <span className="font-bold text-[var(--color-text-muted)] uppercase tracking-wide text-[10px] block">Courier tracking reference</span>
                    {editingTracking ? (
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={trackingNumberForm}
                          onChange={(e) => setTrackingNumberForm(e.target.value)}
                          placeholder="Tracking #..."
                          className="flex-1 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] rounded-lg px-2 py-1 text-sm focus:outline-hidden focus:border-gold-500"
                        />
                        <button
                          onClick={handleSaveTrackingNumber}
                          disabled={submitting}
                          className="bg-gold-500 text-dark-bg px-3 py-1 rounded-lg font-bold text-xs cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          onClick={() => setEditingTracking(false)}
                          className="bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] px-2 py-1 rounded-lg text-xs cursor-pointer"
                        >
                          X
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-black text-[var(--color-text-primary)]">
                          {selectedOrder.courierTrackingNumber || <span className="text-[var(--color-text-muted)] italic">No Tracking Assigned</span>}
                        </span>
                        <button
                          onClick={() => setEditingTracking(true)}
                          className="text-gold-400 hover:text-gold-300 font-bold text-xs flex items-center gap-0.5 cursor-pointer"
                        >
                          <Edit size={11} /> Edit Code
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Billing, Invoice & Cash Collection */}
              <div className="px-6 space-y-4 text-sm">
                <div className="space-y-2 border-t border-[var(--color-border-primary)] pt-4">
                  <h5 className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] tracking-wider flex items-center gap-1.5">
                    <DollarSign size={12} className="text-gold-400" />
                    Billing & Invoicing
                  </h5>
                  <div className="p-3.5 bg-[var(--color-surface-muted)]/55 border border-[var(--color-border-primary)] rounded-2xl space-y-3">
                    <div className="flex justify-between items-center">
                      <span className="font-semibold text-[var(--color-text-secondary)]">Payment Status:</span>
                      <span className={`inline-block text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                        selectedOrder.paymentStatus === 'Paid'
                          ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]'
                          : selectedOrder.paymentStatus === 'Partial'
                            ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]'
                            : 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]'
                      }`}>
                        {selectedOrder.paymentStatus}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-sm font-mono border-t border-[var(--color-border-subtle)] pt-2.5">
                      <div>
                        <span className="text-[10px] uppercase text-[var(--color-text-muted)] font-bold block">Paid</span>
                        <span className="font-black text-[var(--color-success-text)]">৳{roundMoney2(selectedOrder.amountPaid || 0).toLocaleString()}</span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase text-[var(--color-text-muted)] font-bold block">Outstanding</span>
                        <span className={`font-black ${roundMoney2(selectedOrder.amountDue || 0) > 0 ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-secondary)]'}`}>
                          ৳{roundMoney2(selectedOrder.amountDue || 0).toLocaleString()}
                        </span>
                      </div>
                    </div>

                    {(() => {
                      const calc = computeStaffCourierDue(selectedOrder);
                      if (selectedOrder.status === 'Returned/Cancelled') return null;
                      if (!calc.isOwnDelivery && calc.codAmount > 0) {
                        return (
                          <div className="p-2.5 rounded-xl bg-[var(--color-info-bg)] border border-[var(--color-info-border)] text-xs space-y-0.5">
                            <div className="flex items-center justify-between font-bold text-[var(--color-info-text)]">
                              <span>Courier due ({calc.courierName})</span>
                              <span className="font-mono">৳{calc.courierRemit.toLocaleString()}</span>
                            </div>
                            <div className="text-[10px] text-[var(--color-text-secondary)]">
                              COD ৳{calc.codAmount.toLocaleString()} − Fee ৳{calc.courierFeeActual.toLocaleString()} (Customer invoice: ৳{calc.invoiceTotal.toLocaleString()})
                            </div>
                            {calc.courierShortfallPayable > 0 && (
                              <div className="text-[10px] font-bold text-[var(--color-danger-text)]">
                                Shortfall owed to courier: ৳{calc.courierShortfallPayable.toLocaleString()}
                              </div>
                            )}
                          </div>
                        );
                      }
                      if (!calc.isOwnDelivery && calc.codAmount === 0 && (calc.deliveryChargeBilled > 0 || calc.courierFeeActual > 0)) {
                        return (
                          <div className="p-2.5 rounded-xl bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-xs text-[var(--color-warning-text)]">
                            <span className="font-bold">Prepaid Order (COD ৳0)</span> · Billed delivery ৳{calc.deliveryChargeBilled.toLocaleString()}
                          </div>
                        );
                      }
                      if (calc.isOwnDelivery) {
                        return (
                          <div className="p-2 rounded-xl bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] text-[11px] text-[var(--color-text-secondary)]">
                            Own Delivery (Sky Express · ৳0 courier fee)
                          </div>
                        );
                      }
                      return null;
                    })()}

                    <div className="flex flex-col gap-2 pt-2 border-t border-[var(--color-border-subtle)]">
                      {selectedOrder.invoiceId ? (
                        <div className="bg-gold-500/12 p-2.5 rounded-xl border border-gold-500/35 flex items-center justify-between">
                          <span className="font-mono text-xs text-gold-400 font-bold">✓ Invoice Linked</span>
                          <span className="text-[10px] font-mono text-[var(--color-text-muted)]">({selectedOrder.invoiceId.substring(0, 8).toUpperCase()})</span>
                        </div>
                      ) : (
                        <button
                          onClick={handleManualGenerateInvoice}
                          disabled={invoiceGenerating}
                          className="sm-btn-press w-full py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black rounded-xl transition-all text-center cursor-pointer flex items-center justify-center gap-1 disabled:opacity-50"
                        >
                          {invoiceGenerating ? 'Generating...' : 'Generate Invoice'}
                        </button>
                      )}

                      {selectedOrder.amountDue > 0 && (
                        <button
                          onClick={() => {
                            setPaymentAmount('');
                            setPaymentMethod('Cash');
                            setShowPaymentModal(true);
                          }}
                          className="sm-btn-press w-full py-2 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-primary)] font-bold rounded-xl transition-all text-center cursor-pointer flex items-center justify-center gap-1"
                        >
                          Record Partial Payment
                        </button>
                      )}

                      {isSuperAdmin && (() => {
                        const calc = computeStaffCourierDue(selectedOrder);
                        const canPayCourierFee =
                          !calc.isOwnDelivery &&
                          calc.codAmount === 0 &&
                          selectedOrder.status !== 'Returned/Cancelled' &&
                          (!selectedOrder.courierFeePaid || selectedOrder.courierFeePaid <= 0);
                        const courierFeeAlreadyPaid =
                          !calc.isOwnDelivery && (selectedOrder.courierFeePaid || 0) > 0;
                        const canLogReturnCost =
                          selectedOrder.status === 'Returned/Cancelled' &&
                          (!selectedOrder.returnCourierCost || selectedOrder.returnCourierCost <= 0);
                        const returnCostAlreadyLogged =
                          selectedOrder.status === 'Returned/Cancelled' && (selectedOrder.returnCourierCost || 0) > 0;

                        return (
                          <div className="pt-2 mt-1 border-t border-[var(--color-border-subtle)] space-y-1.5">
                            {canPayCourierFee && (
                              <button
                                type="button"
                                onClick={openPayCourierModal}
                                className="sm-btn-press w-full py-2 bg-[var(--color-info-bg)] hover:bg-blue-500/25 border border-[var(--color-info-border)] text-[var(--color-info-text)] font-bold rounded-xl text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5"
                              >
                                <Truck size={13} /> Pay courier fee
                              </button>
                            )}
                            {courierFeeAlreadyPaid && (
                              <div className="px-2.5 py-1.5 rounded-lg bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[11px] font-bold text-[var(--color-success-text)]">
                                ✓ Courier fee paid: ৳{Number(selectedOrder.courierFeePaid).toLocaleString()}
                              </div>
                            )}

                            {canLogReturnCost && (
                              <button
                                type="button"
                                onClick={openReturnCostModal}
                                className="sm-btn-press w-full py-2 bg-[var(--color-danger-bg)] hover:bg-red-500/25 border border-[var(--color-danger-border)] text-[var(--color-danger-text)] font-bold rounded-xl text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5"
                              >
                                <RotateCcw size={13} /> Return courier cost
                              </button>
                            )}
                            {returnCostAlreadyLogged && (
                              <div className="px-2.5 py-1.5 rounded-lg bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-[11px] font-bold text-[var(--color-warning-text)]">
                                ✓ Return courier cost: ৳{Number(selectedOrder.returnCourierCost).toLocaleString()}
                              </div>
                            )}

                            <button
                              type="button"
                              disabled={manualPostingOrder}
                              onClick={handleManualPostOrderToFinance}
                              className="w-full py-1.5 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] font-bold rounded-xl text-[11px] transition-all cursor-pointer disabled:opacity-50"
                            >
                              {manualPostingOrder ? 'Posting to Finance...' : 'Post / Sync to Finance Ledger'}
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>

                {/* Cash Collections Log */}
                {selectedOrder.paymentHistory && selectedOrder.paymentHistory.length > 0 && (
                  <div className="space-y-2">
                    <h5 className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] tracking-wider">Payment History log</h5>
                    <div className="bg-[var(--color-surface-muted)]/55 border border-[var(--color-border-primary)] rounded-2xl p-3 space-y-2 max-h-36 overflow-y-auto">
                      {selectedOrder.paymentHistory.map((ph, idx) => (
                        <div key={idx} className="flex justify-between items-center text-sm border-b border-[var(--color-border-subtle)] last:border-0 pb-1.5 last:pb-0">
                          <div>
                            <p className="font-semibold text-[var(--color-text-primary)]">৳{ph.amount.toLocaleString()} ({ph.label || ph.method})</p>
                            <p className="text-[10px] text-[var(--color-text-muted)]">By {ph.recordedBy}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-[var(--color-text-muted)]">{new Date(ph.date).toLocaleDateString('en-GB')}</span>
                            {ph.isPreOrderAdvance ? (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border border-[var(--color-warning-border)]">
                                Locked
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleDeletePaymentEntry(idx, ph)}
                                title="Delete payment entry"
                                className="p-1 text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] rounded-md transition-colors cursor-pointer"
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                      <div className="pt-2 mt-2 border-t border-[var(--color-border-primary)] text-right">
                        {roundMoney2(selectedOrder.amountDue || 0) === 0 ? (
                          <div className="flex items-center justify-end gap-1 text-[var(--color-success-text)]">
                            <Check size={14} />
                            <span className="font-bold text-xs">Fully Settled</span>
                          </div>
                        ) : (
                          <span className="font-bold text-xs text-[var(--color-danger-text)] font-mono">
                            Remaining Due: ৳{roundMoney2(selectedOrder.amountDue || 0).toLocaleString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Courier & Client info */}
              <div className="px-6 pb-6 space-y-4 text-sm">
                {/* Client Profile */}
                <div className="space-y-2">
                  <h5 className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] tracking-wider">Client Recipient</h5>
                  <div className="p-3 bg-[var(--color-surface-muted)]/55 border border-[var(--color-border-primary)] rounded-2xl space-y-2">
                    <div className="flex items-center gap-2">
                      <User size={12} className="text-gold-400" />
                      <span className="font-bold text-[var(--color-text-primary)]">{selectedOrder.customerName}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Phone size={12} className="text-[var(--color-text-muted)]" />
                      <span className="font-mono text-[var(--color-text-secondary)]">{selectedOrder.customerPhone}</span>
                    </div>
                    <div className="flex items-start gap-2">
                      <MapPin size={12} className="text-[var(--color-text-muted)] mt-0.5 shrink-0" />
                      <span className="text-[var(--color-text-secondary)] leading-normal">{selectedOrder.deliveryAddress}</span>
                    </div>
                  </div>
                </div>

                {/* Items Ordered */}
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <h5 className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] tracking-wider">Sales Catalog lines</h5>
                    <button
                      type="button"
                      onClick={() => handleOpenEditModal(selectedOrder)}
                      className="text-[11px] font-bold text-gold-400 hover:text-gold-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Edit size={11} /> Edit Items & Prices
                    </button>
                  </div>
                  <div className="p-3 bg-[var(--color-surface-muted)]/55 border border-[var(--color-border-primary)] rounded-2xl divide-y divide-[var(--color-border-subtle)] max-h-[160px] overflow-y-auto space-y-2">
                    {selectedOrder.items.map((item, idx) => (
                      <div key={idx} className="flex justify-between items-center text-sm pt-2 first:pt-0">
                        <div className="min-w-0 pr-2">
                          <p className="font-bold text-[var(--color-text-primary)] truncate">{item.productName}</p>
                          <span className="text-xs text-[var(--color-text-muted)] font-mono">Var: {item.variantLabel}</span>
                        </div>
                        <div className="text-right flex-shrink-0 font-mono">
                          <span className="text-[var(--color-text-muted)] font-semibold">{item.qty} x </span>
                          <span className="font-black text-gold-400">৳{item.unitPrice.toLocaleString()}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Super Admin Per-Transaction Profit/Loss View */}
                {isSuperAdmin && (() => {
                  let totalCOGS = 0;
                  const lines = (selectedOrder.items || []).map(item => {
                    const unitCost = roundMoney2(resolveOrderItemUnitCost(item));
                    const unitSell = roundMoney2(Number(item.unitPrice) || 0);
                    const qty = Number(item.qty) || 1;
                    const lineCost = roundMoney2(unitCost * qty);
                    const lineProfit = roundMoney2((unitSell - unitCost) * qty);
                    totalCOGS = roundMoney2(totalCOGS + lineCost);
                    return {
                      name: item.productName,
                      variant: item.variantLabel,
                      unitSell,
                      unitCost,
                      margin: roundMoney2(unitSell - unitCost),
                      qty,
                      lineProfit
                    };
                  });
                  const totalRev = roundMoney2(Number(selectedOrder.totalAmount) || 0);
                  const netProfit = roundMoney2(totalRev - totalCOGS);
                  const isLoss = netProfit < 0;

                  return (
                    <div className={`p-3.5 rounded-2xl border space-y-2.5 ${isLoss ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)]' : 'bg-[var(--color-surface-muted)]/70 border-gold-500/30'}`}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded ${isLoss ? 'bg-red-500/25 text-[var(--color-danger-text)] font-black' : 'bg-gold-500/20 text-gold-400'}`}>
                            {isLoss ? '⚠️ LOSS ORDER' : 'PROFIT ANALYSIS'}
                          </span>
                          <span className={`text-[10px] font-mono ${isLoss ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-muted)]'}`}>
                            (Super Admin Only)
                          </span>
                        </div>
                        <span className={`text-xs font-mono font-black ${isLoss ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-success-text)]'}`}>
                          {isLoss ? 'LOSS: -৳' : 'PROFIT: +৳'}{Math.abs(netProfit).toLocaleString()}
                        </span>
                      </div>

                      <div className={`overflow-x-auto rounded-xl border text-[11px] ${isLoss ? 'bg-[var(--color-surface-card)] border-[var(--color-danger-border)]' : 'bg-[var(--color-surface-card)] border-[var(--color-border-primary)]'}`}>
                        <table className="w-full text-left font-mono">
                          <thead className={`text-[9px] uppercase border-b ${isLoss ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]' : 'bg-[var(--color-table-header-bg)] text-[var(--color-table-header-text)] border-[var(--color-border-primary)]'}`}>
                            <tr>
                              <th className="py-1.5 px-2">Item</th>
                              <th className="py-1.5 px-1.5 text-right">Sell</th>
                              <th className="py-1.5 px-1.5 text-right">Cost</th>
                              <th className="py-1.5 px-1.5 text-center">Qty</th>
                              <th className="py-1.5 px-2 text-right">Margin</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--color-border-subtle)]">
                            {lines.map((l, i) => (
                              <tr key={i}>
                                <td className="py-1.5 px-2 font-sans truncate max-w-[110px] text-[var(--color-text-primary)]">
                                  {l.name}
                                </td>
                                <td className="py-1.5 px-1.5 text-right text-[var(--color-text-secondary)]">৳{l.unitSell}</td>
                                <td className="py-1.5 px-1.5 text-right text-[var(--color-text-muted)]">৳{l.unitCost}</td>
                                <td className="py-1.5 px-1.5 text-center text-[var(--color-text-muted)]">{l.qty}</td>
                                <td className={`py-1.5 px-2 text-right font-black ${l.lineProfit >= 0 ? 'text-[var(--color-success-text)]' : 'text-[var(--color-danger-text)]'}`}>
                                  {l.lineProfit >= 0 ? '+' : ''}৳{l.lineProfit}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className={`flex items-center justify-between text-[11px] font-mono pt-1 ${isLoss ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-text-secondary)]'}`}>
                        <span>Total COGS: ৳{totalCOGS.toLocaleString()}</span>
                        <span>Net Margin: <strong className={isLoss ? 'text-[var(--color-danger-text)] font-black' : 'text-[var(--color-success-text)] font-black'}>
                          {isLoss ? '-৳' : '+৳'}{Math.abs(netProfit).toLocaleString()}
                        </strong></span>
                      </div>
                    </div>
                  );
                })()}

                {/* Status Timeline History */}
                <div className="space-y-2">
                  <h5 className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] tracking-wider">Status Transition History</h5>
                  <div className="space-y-2 max-h-[140px] overflow-y-auto pr-1">
                    {selectedOrder.statusHistory.map((h, idx) => (
                      <div key={idx} className="relative flex gap-2 text-xs items-start border-l-2 border-gold-500/45 pl-3.5 py-1 ml-2">
                        <span className="absolute -left-[5px] top-2 w-2 h-2 rounded-full bg-gold-400" />
                        <div className="flex-1 min-w-0">
                          <span className="font-bold text-[var(--color-text-primary)] uppercase">{h.status}</span>
                          <p className="text-[var(--color-text-muted)] mt-0.5 truncate">By {h.changedBy}</p>
                        </div>
                        <span className="font-mono text-[var(--color-text-muted)] whitespace-nowrap">{new Date(h.timestamp).toLocaleTimeString()}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Notes and creator */}
                <div className="space-y-1 bg-[var(--color-surface-muted)]/45 p-3 rounded-2xl border border-dashed border-[var(--color-border-primary)] text-xs text-[var(--color-text-muted)]">
                  <p>Channel: <span className="font-bold text-[var(--color-text-secondary)]">{selectedOrder.salesChannel}</span> | Courier: <span className="font-bold text-[var(--color-text-secondary)]">{selectedOrder.courier}</span></p>
                  <p>Creator: <span className="font-mono text-[var(--color-text-secondary)]">{selectedOrder.createdBy}</span> | Created: <span className="font-mono text-[var(--color-text-secondary)]">{new Date(selectedOrder.createdAt).toLocaleDateString()}</span></p>
                  {selectedOrder.notes && <p className="mt-1 border-t border-[var(--color-border-subtle)] pt-1 text-[var(--color-text-secondary)] italic">" {selectedOrder.notes} "</p>}
                </div>

                {/* Superadmin Delete Document Option */}
                {isSuperAdmin && (
                  <button
                    onClick={() => handleDeleteOrderClick(selectedOrder.id)}
                    className="sm-btn-press w-full py-2 bg-[var(--color-danger-bg)] hover:bg-red-500/25 border border-[var(--color-danger-border)] text-[var(--color-danger-text)] font-mono text-xs rounded-xl flex items-center justify-center gap-1 cursor-pointer transition-colors"
                  >
                    <Trash2 size={12} /> Permanently Delete Order Document
                  </button>
                )}
              </div>

            </div>
          ) : (
            <div className="sm-glass-card p-8 rounded-3xl text-center text-[var(--color-text-muted)] flex flex-col items-center justify-center py-20">
              <div className="w-14 h-14 rounded-2xl bg-[var(--color-surface-muted)]/70 border border-[var(--color-border-primary)] flex items-center justify-center mb-3">
                <Eye size={26} className="text-gold-400/75" />
              </div>
              <span className="text-sm font-mono uppercase font-bold text-[var(--color-text-secondary)]">No Order Selected</span>
              <p className="text-xs text-[var(--color-text-muted)] mt-1 max-w-xs leading-normal">
                Click on any client invoice row from the order desk list to inspect full item details, status logs, tracking codes, and payment statuses.
              </p>
            </div>
          )}
        </div>

      </div>

      {/* CREATE ORDER WIZARD MODAL */}
      <SafeModalPortal
        isOpen={showCreateModal}
        disableClose={submitting}
        fallbackTitle="অর্ডার তৈরির ফর্ম দেখানো যায়নি"
        onClose={() => {
          if (submitting) return;
          setConfirmDialog({
            isOpen: true,
            title: "Discard Wizard",
            message: "Are you sure you want to discard all wizard edits?",
            onConfirm: () => {
              setConfirmDialog(null);
              setShowCreateModal(false);
              resetWizard();
            }
          });
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 bg-[var(--color-overlay)] z-50 flex items-center justify-center p-2 sm:p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) {
              setConfirmDialog({
                isOpen: true,
                title: "Discard Wizard",
                message: "Are you sure you want to discard all wizard edits?",
                onConfirm: () => {
                  setConfirmDialog(null);
                  setShowCreateModal(false);
                  resetWizard();
                }
              });
            }
          }}
        >
          <div className={`sm-glass-card sm-modal-enter rounded-3xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh] transition-all duration-300 ${wizardStep === 3 ? 'max-w-6xl' : 'max-w-2xl'}`}>
            
            {/* Modal Header */}
            <div className="bg-[var(--color-surface-muted)]/85 border-b border-[var(--color-border-primary)] p-5 flex justify-between items-center flex-shrink-0">
              <div>
                <h3 className="font-black font-sans uppercase tracking-tight text-sm text-[var(--color-text-primary)]">Create Sales Order</h3>
                <p className="text-xs text-gold-400 font-mono tracking-widest uppercase mt-0.5">Step {wizardStep} of 5: {
                  wizardStep === 1 ? 'Customer Recipient' :
                  wizardStep === 2 ? 'Fulfillment & Channels' :
                  wizardStep === 3 ? 'Catalog Items selection' :
                  wizardStep === 4 ? 'Payment Ledger settings' :
                  'Final Review & Place Order'
                }</p>
              </div>
              <button 
                onClick={() => {
                  setConfirmDialog({
                    isOpen: true,
                    title: "Discard Wizard",
                    message: "Are you sure you want to discard all wizard edits?",
                    onConfirm: () => {
                      setConfirmDialog(null);
                      setShowCreateModal(false);
                      resetWizard();
                    }
                  });
                }}
                className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] p-1.5 hover:bg-[var(--color-surface-card-hover)] rounded-lg cursor-pointer transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* Wizard Navigation Progress dots */}
            <div className="bg-[var(--color-surface-muted)]/45 border-b border-[var(--color-border-primary)] px-6 py-3 flex justify-between items-center flex-shrink-0 text-xs font-mono">
              <div className="flex gap-1.5">
                {[1, 2, 3, 4, 5].map(step => (
                  <div 
                    key={step} 
                    className={`w-6 h-6 rounded-full flex items-center justify-center font-bold font-sans transition-colors ${
                      wizardStep === step ? 'bg-gold-500 text-dark-bg shadow-xs' :
                      wizardStep > step ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border border-[var(--color-success-border)]' :
                      'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] border border-[var(--color-border-primary)]'
                    }`}
                  >
                    {step}
                  </div>
                ))}
              </div>
              <span className="text-[var(--color-text-muted)]">Order Sub-brand: <strong className="text-gold-400">{orderSubBrand}</strong></span>
            </div>

            {/* Scrollable Form Body */}
            <div className="flex-1 p-6 overflow-y-auto space-y-4">
              
              {/* STEP 1: CUSTOMER ASSOCIATION */}
              {wizardStep === 1 && (
                <div className="space-y-4">
                  <div className="flex gap-3 border-b border-[var(--color-border-primary)] pb-3">
                    <button
                      type="button"
                      onClick={() => setIsNewCustomer(false)}
                      className={`flex-1 py-2 text-sm font-bold rounded-xl border transition-colors cursor-pointer ${!isNewCustomer ? 'bg-gold-500 text-dark-bg border-gold-500' : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:bg-[var(--color-surface-card-hover)]'}`}
                    >
                      Search Existing Client Database
                    </button>
                    <button
                      type="button"
                      onClick={handleStartNewCustomerForm}
                      className={`flex-1 py-2 text-sm font-bold rounded-xl border transition-colors cursor-pointer ${isNewCustomer ? 'bg-gold-500 text-dark-bg border-gold-500' : 'bg-[var(--color-surface-muted)] text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:bg-[var(--color-surface-card-hover)]'}`}
                    >
                      Quick-Add New Customer
                    </button>
                  </div>

                  {!isNewCustomer ? (
                    <div className="space-y-3">
                      <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)]">Search Existing Client *</label>
                      <div className="relative">
                        <Search className="absolute left-3.5 top-3 text-[var(--color-text-muted)]" size={16} />
                        <input
                          type="text"
                          placeholder="Type Name or Phone Number..."
                          value={customerSearch}
                          onChange={(e) => {
                            setCustomerSearch(e.target.value);
                            setSelectedCustomerId('');
                          }}
                          className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2.5 pl-10 pr-4 text-sm text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                        />
                      </div>

                      {/* Dropdown Results */}
                      {filteredCustomersSearch.length > 0 && (
                        <div className="sm-glass-card sm-dropdown-enter rounded-xl overflow-hidden shadow-lg divide-y divide-[var(--color-border-subtle)]">
                          {filteredCustomersSearch.map(c => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => handleSelectCustomer(c)}
                              className="w-full text-left px-4 py-2.5 hover:bg-gold-500/12 text-sm flex justify-between items-center transition-colors cursor-pointer"
                            >
                              <div>
                                {c.customerId && (
                                  <span className="font-bold text-gold-400 font-mono text-xs mr-2 bg-gold-500/12 border border-gold-500/30 px-1.5 py-0.5 rounded">
                                    {c.customerId}
                                  </span>
                                )}
                                <span className="font-bold text-[var(--color-text-primary)]">{c.name}</span>
                                <span className="text-[var(--color-text-muted)] font-mono ml-2">({c.phone})</span>
                              </div>
                              <span className="text-[10px] font-mono text-[var(--color-text-secondary)] bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] px-2 py-0.5 rounded">Select</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Selected Client Badge */}
                      {selectedCustomerId && (
                        <div className="bg-[var(--color-success-bg)] border border-[var(--color-success-border)] p-4 rounded-2xl text-sm flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <UserCheck className="text-[var(--color-success-text)]" size={18} />
                            <div>
                              <p className="font-bold text-[var(--color-text-primary)]">{custName}</p>
                              <p className="text-[var(--color-text-secondary)] font-mono text-xs mt-0.5">{custPhone} | {custAddress || 'No Address'}</p>
                            </div>
                          </div>
                          <span className="text-xs font-black uppercase tracking-wider text-[var(--color-success-text)] bg-emerald-500/15 border border-[var(--color-success-border)] px-2.5 py-0.5 rounded">Linked</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="col-span-1">
                        <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Full Name *</label>
                        <input
                          type="text"
                          value={custName}
                          onChange={(e) => setCustName(e.target.value)}
                          className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                          placeholder="e.g. Shakib Al Hasan"
                          required
                        />
                      </div>
                      <div className="col-span-1">
                        <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Phone Number * (Bangladesh)</label>
                        <input
                          type="text"
                          value={custPhone}
                          onChange={(e) => setCustPhone(e.target.value)}
                          className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] rounded-xl py-2.5 px-3 text-sm font-mono focus:outline-hidden focus:border-gold-500"
                          placeholder="e.g. 01712345678"
                          required
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Billing / Delivery Address</label>
                        <textarea
                          value={custAddress}
                          onChange={(e) => {
                            setCustAddress(e.target.value);
                            setDeliveryAddress(e.target.value);
                          }}
                          className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                          rows={2}
                          placeholder="Full delivery location details..."
                        />
                      </div>
                      <div className="col-span-1">
                        <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Sub-brand affiliation</label>
                        <select
                          value={custSubBrand}
                          onChange={(e) => setCustSubBrand(e.target.value)}
                          className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                        >
                          <option value="">No specific brand (All Selling Brands)</option>
                          {activeAllowedBrands.map((sb) => (
                            <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode})</option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-1">
                        <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Client Notes</label>
                        <input
                          type="text"
                          value={custNotes}
                          onChange={(e) => setCustNotes(e.target.value)}
                          className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                          placeholder="e.g. Prefers red accessories"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 2: FULFILLMENT & SETTINGS */}
              {wizardStep === 2 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Selling Sub-Brand *</label>
                    <select
                      value={orderSubBrand}
                      onChange={(e) => setOrderSubBrand(e.target.value)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] rounded-xl py-2.5 px-3 text-sm font-semibold focus:outline-hidden focus:border-gold-500"
                    >
                      {activeAllowedBrands.map((sb) => (
                        <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Sales Channel *</label>
                    <select
                      value={orderSalesChannel}
                      onChange={(e) => setOrderSalesChannel(e.target.value as any)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                    >
                      <option value="Direct/WhatsApp">Direct / WhatsApp</option>
                      <option value="Facebook">Facebook Inbox</option>
                      <option value="TikTok">TikTok Video Shop</option>
                      <option value="Instagram">Instagram DM</option>
                      <option value="Daraz">Daraz Mall</option>
                      <option value="CartUp">CartUp Website</option>
                      <option value="Packly">Packly Integration</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Courier Service Partner *</label>
                    <select
                      value={orderCourier}
                      onChange={(e) => setOrderCourier(e.target.value as any)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                    >
                      <option value="CarryBee (Inside Dhaka)">CarryBee (Inside Dhaka)</option>
                      <option value="Steadfast (Outside Dhaka)">Steadfast (Outside Dhaka)</option>
                      <option value="Paperfly">Paperfly</option>
                      <option value="Hand to Hand">Hand to Hand</option>
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Delivery Address *</label>
                    <textarea
                      value={deliveryAddress}
                      onChange={(e) => setDeliveryAddress(e.target.value)}
                      rows={2.5}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                      placeholder="Address where courier will dispatch items..."
                      required
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Order Memo / Notes</label>
                    <input
                      type="text"
                      value={orderNotes}
                      onChange={(e) => setOrderNotes(e.target.value)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                      placeholder="Add specific delivery deadlines or gift sample logs..."
                    />
                  </div>
                </div>
              )}

              {/* STEP 3: ITEMS SELECTION */}
              {wizardStep === 3 && (
                <div className="space-y-4">
                  <CatalogItemSelection 
                    products={products}
                    orderItems={orderItems}
                    setOrderItems={setOrderItems}
                    onNext={() => setWizardStep(4)}
                    subBrands={subBrands}
                    companySettings={companySettings}
                  />
                </div>
              )}
              {/* STEP 4: PAYMENT OPTIONS */}
              {wizardStep === 4 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[var(--color-surface-muted)]/55 p-4 rounded-2xl border border-[var(--color-border-primary)]">
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Discount Amount (৳)</label>
                      <input
                        type="number"
                        min={0}
                        value={orderDiscount}
                        onChange={(e) => setOrderDiscount(e.target.value)}
                        placeholder="0"
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm font-mono font-bold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Delivery / Shipping Charge (৳)</label>
                      <input
                        type="number"
                        min={0}
                        value={orderShippingCharge}
                        onChange={(e) => setOrderShippingCharge(e.target.value)}
                        placeholder="0"
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm font-mono font-bold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>
                  </div>

                  {orderCourier !== 'Hand to Hand' && (
                    <div className="p-3 rounded-xl bg-[var(--color-info-bg)] border border-[var(--color-info-border)] text-xs text-[var(--color-info-text)] leading-relaxed">
                      <strong>External Courier COD Rule ({orderCourier}):</strong> Keep status as{' '}
                      <strong>Unpaid (Full Due)</strong> unless the customer already paid online via{' '}
                      <strong>bKash / Nagad / Bank Transfer</strong>. Courier COD is collected on delivery and settles later via{' '}
                      <strong>Finance → Courier Settlement</strong> (never posted to Cash in Hand).
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Payment Method *</label>
                      <select
                        value={orderPaymentMethod}
                        onChange={(e) => setOrderPaymentMethod(e.target.value as any)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                      >
                        <option value="Cash">
                          {orderCourier === 'Hand to Hand'
                            ? 'Cash received (deposited to City Bank)'
                            : 'COD / Cash via City Bank Settlement'}
                        </option>
                        <option value="bKash">bKash Personal / Merchant</option>
                        <option value="Nagad">Nagad Mobile Wallet</option>
                        <option value="Bank Transfer">City Bank / Eastern Bank</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Payment Status *</label>
                      <select
                        value={orderPaymentStatus}
                        onChange={(e) => setOrderPaymentStatus(e.target.value as any)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] text-[var(--color-input-text)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500"
                      >
                        <option value="Due">Unpaid (Full Due)</option>
                        <option value="Paid">Fully Paid</option>
                        <option value="Partial">Partial Downpayment</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Amount Received (৳)</label>
                      <input
                        type="number"
                        value={orderAmountPaid}
                        disabled={orderPaymentStatus !== 'Partial'}
                        onChange={(e) => setOrderAmountPaid(Math.max(0, roundMoney2(parseFloat(e.target.value) || 0)))}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2.5 px-3 text-sm font-mono font-bold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 disabled:opacity-50"
                        min={0}
                        max={orderTotal}
                      />
                    </div>
                  </div>

                  <div className="bg-[var(--color-surface-muted)]/75 border border-gold-500/30 text-[var(--color-text-primary)] p-4 rounded-2xl font-mono text-xs space-y-2">
                    <div className="flex justify-between text-[var(--color-text-secondary)]">
                      <span>Items Subtotal:</span>
                      <span>৳{orderSubtotal.toLocaleString()}</span>
                    </div>
                    { orderDiscountVal > 0 && (
                      <div className="flex justify-between text-[var(--color-success-text)]">
                        <span>Discount:</span>
                        <span>-৳{orderDiscountVal.toLocaleString()}</span>
                      </div>
                    )}
                    { orderShippingVal > 0 && (
                      <div className="flex justify-between text-gold-400">
                        <span>Shipping Charge:</span>
                        <span>+৳{orderShippingVal.toLocaleString()}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-[var(--color-text-primary)] font-black text-sm border-t border-[var(--color-border-primary)] pt-2">
                      <span>Grand Total:</span>
                      <AnimatedNumber value={orderTotal} prefix="৳" className="text-gold-400" />
                    </div>
                    <div className="flex justify-between text-[var(--color-text-secondary)] border-t border-[var(--color-border-subtle)] pt-1">
                      <span>Amount Paid:</span>
                      <span className="font-bold text-[var(--color-success-text)]">৳{roundMoney2(orderAmountPaid).toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between text-[var(--color-text-secondary)]">
                      <span>Remaining Balance (Due):</span>
                      <span className="font-bold text-[var(--color-danger-text)]">৳{Math.max(0, roundMoney2(orderTotal - orderAmountPaid)).toLocaleString()}</span>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 5: REVIEW & CONFIRM */}
              {wizardStep === 5 && (
                <div className="space-y-4">
                  <div className="bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] p-4 rounded-2xl flex items-start gap-2.5 text-sm text-[var(--color-warning-text)] leading-normal">
                    <AlertCircle className="text-[var(--color-warning-text)] flex-shrink-0 mt-0.5" size={16} />
                    <div>
                      <p className="font-bold">Important Confirmation Warning</p>
                      <p className="text-xs mt-0.5 text-[var(--color-text-secondary)]">
                        A newly submitted order starts in the <strong>Pending</strong> state. Stock quantities will <strong>NOT</strong> be deducted from the inventory catalog until this order is explicitly confirmed in the dashboard.
                      </p>
                    </div>
                  </div>

                  {/* Summary Card */}
                  <div className="bg-[var(--color-surface-muted)]/60 border border-[var(--color-border-primary)] p-5 rounded-2xl space-y-4 text-sm">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <span className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] block">Client Name</span>
                        <span className="font-bold text-[var(--color-text-primary)]">{custName} ({custPhone})</span>
                      </div>
                      <div>
                        <span className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] block">Selling Sub-Brand</span>
                        <span className="font-bold text-[var(--color-text-primary)]">{formatBrandBadgeMeta(orderSubBrand, subBrands, companySettings).label} ({orderSubBrand})</span>
                      </div>
                      <div>
                        <span className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] block">Sales Channel & Courier</span>
                        <span className="font-semibold text-[var(--color-text-secondary)]">{orderSalesChannel} via {orderCourier}</span>
                      </div>
                      <div>
                        <span className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] block">Payment Ledger</span>
                        <span className="font-semibold text-[var(--color-text-secondary)]">{orderPaymentMethod} ({orderPaymentStatus})</span>
                      </div>
                    </div>

                    <div className="border-t border-[var(--color-border-primary)] pt-3">
                      <span className="font-bold text-[var(--color-text-muted)] uppercase text-[10px] block mb-2">Item invoice list</span>
                      <div className="space-y-1.5 font-mono max-h-[120px] overflow-y-auto">
                        {orderItems.map((item, idx) => (
                          <div key={idx} className="flex justify-between items-center text-sm">
                            <span className="text-[var(--color-text-secondary)] truncate max-w-[200px]">{item.productName} ({item.variantLabel})</span>
                            <span className="font-bold text-[var(--color-text-primary)]">{item.qty} x ৳{item.unitPrice.toLocaleString()}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="border-t border-[var(--color-border-primary)] pt-3 space-y-1 font-mono text-xs text-[var(--color-text-secondary)]">
                      <div className="flex justify-between">
                        <span>Subtotal:</span>
                        <span>৳{orderSubtotal.toLocaleString()}</span>
                      </div>
                      { orderDiscountVal > 0 && (
                        <div className="flex justify-between text-[var(--color-success-text)] font-semibold">
                          <span>Discount:</span>
                          <span>-৳{orderDiscountVal.toLocaleString()}</span>
                        </div>
                      )}
                      { orderShippingVal > 0 && (
                        <div className="flex justify-between text-gold-400 font-semibold">
                          <span>Delivery / Shipping Charge:</span>
                          <span>+৳{orderShippingVal.toLocaleString()}</span>
                        </div>
                      )}
                      <div className="flex justify-between items-center font-mono font-black text-sm pt-2 border-t border-[var(--color-border-primary)]">
                        <span className="text-[var(--color-text-primary)]">GRAND TOTAL</span>
                        <AnimatedNumber value={orderTotal} prefix="৳" className="text-dark-bg bg-gold-500 px-3 py-1 rounded-md text-sm" />
                      </div>
                    </div>
                  </div>
                </div>
              )}

            </div>

            {/* Modal Footer (Wizard Buttons) */}
            <div className="bg-[var(--color-surface-muted)]/75 border-t border-[var(--color-border-primary)] p-5 flex justify-between items-center flex-shrink-0">
              <button
                type="button"
                disabled={wizardStep === 1 || submitting}
                onClick={() => setWizardStep(prev => prev - 1)}
                className="inline-flex items-center gap-1 px-4 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] font-bold text-sm uppercase rounded-xl cursor-pointer disabled:opacity-50 transition-colors"
              >
                <ChevronLeft size={14} /> Back
              </button>

              {wizardStep === 3 ? (
                 <div className="text-xs text-[var(--color-text-muted)] font-bold uppercase tracking-wider">Use 'Proceed to Checkout' in Cart</div>
              ) : wizardStep < 5 ? (
                <button
                  type="button"
                  onClick={() => {
                    // Quick validation per step
                    if (wizardStep === 1) {
                      if (!isNewCustomer && !selectedCustomerId) {
                        showToast('Please search and select an existing customer, or quick-add a new client.', 'warning');
                        return;
                      }
                      if (isNewCustomer) {
                        if (!custName.trim()) {
                          showToast('Customer Full Name is required.', 'warning');
                          return;
                        }
                        if (!validateBdPhone(custPhone)) {
                          showToast('Valid Bangladeshi Phone Number (starting with 01) is required.', 'warning');
                          return;
                        }
                      }
                    }
                    if (wizardStep === 2) {
                      if (!deliveryAddress.trim()) {
                        showToast('Fulfillment delivery address is required.', 'warning');
                        return;
                      }
                    }
                    if (wizardStep === 3) {
                      if (orderItems.length === 0) {
                        showToast('Please add at least one line item to the order list.', 'warning');
                        return;
                      }
                    }
                    setWizardStep(prev => prev + 1);
                  }}
                  className="sm-btn-press inline-flex items-center gap-1 px-5 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black text-sm uppercase rounded-xl shadow-md cursor-pointer transition-colors"
                >
                  Next <ChevronRight size={14} />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handlePlaceOrderSubmit}
                  className="sm-btn-press inline-flex items-center gap-1.5 px-6 py-2.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg font-black text-sm uppercase tracking-wider rounded-xl shadow-lg cursor-pointer transition-colors disabled:opacity-50"
                >
                  {submitting ? 'Placing Order...' : 'Submit & Place Order'}
                </button>
              )}
            </div>

          </div>
        </div>
      </SafeModalPortal>

      {/* EDIT ORDER FULL MODAL */}
      <SafeModalPortal
        isOpen={Boolean(showEditModal && editingOrder)}
        disableClose={submitting}
        fallbackTitle="অর্ডার এডিট ফর্ম দেখানো যায়নি"
        onClose={() => {
          if (submitting) return;
          setShowEditModal(false);
          setEditingOrder(null);
        }}
      >
        {editingOrder && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 bg-[var(--color-overlay)] z-50 flex items-center justify-center p-2 sm:p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) {
              setShowEditModal(false);
              setEditingOrder(null);
            }
          }}
        >
          <div className="sm-glass-card sm-modal-enter rounded-3xl w-full max-w-4xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
            
            {/* Modal Header */}
            <div className="bg-[var(--color-surface-muted)]/85 border-b border-[var(--color-border-primary)] p-5 sm:p-6 flex justify-between items-center flex-shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-gold-500 text-dark-bg rounded-xl font-bold">
                  <Edit size={20} />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-lg font-black font-sans uppercase tracking-tight text-[var(--color-text-primary)]">
                      Edit Sales Order
                    </h3>
                    <span className="font-mono text-xs font-bold text-gold-400 bg-gold-500/12 border border-gold-500/30 px-2 py-0.5 rounded-md">
                      #{editingOrder.id.substring(0, 8).toUpperCase()}
                    </span>
                    <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                      editingOrder.status === 'Delivered' ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)] border-[var(--color-success-border)]' :
                      editingOrder.status === 'Returned/Cancelled' ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]' :
                      'bg-[var(--color-info-bg)] text-[var(--color-info-text)] border-[var(--color-info-border)]'
                    }`}>
                      {editingOrder.status}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                    Modify line items, selling prices, quantities, delivery charges, discounts, and customer details.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowEditModal(false);
                  setEditingOrder(null);
                }}
                className="p-2 hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] rounded-xl transition-colors cursor-pointer"
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSaveEditedOrder} className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
              {error && (
                <div className="p-3.5 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] rounded-2xl text-xs flex items-center gap-2 font-medium">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* SECTION 1: Customer & Fulfillment Details */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Customer Details Card */}
                <div className="bg-[var(--color-surface-muted)]/55 p-4 rounded-2xl border border-[var(--color-border-primary)] space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-[var(--color-text-secondary)] pb-1 border-b border-[var(--color-border-primary)]">
                    <User size={13} className="text-gold-400" />
                    Customer Recipient Info
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Customer Name *</label>
                    <input
                      type="text"
                      required
                      value={editCustomerName}
                      onChange={(e) => setEditCustomerName(e.target.value)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500 font-semibold text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)]"
                      placeholder="e.g. Shakib Al Hasan"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Phone Number *</label>
                    <input
                      type="text"
                      required
                      value={editCustomerPhone}
                      onChange={(e) => setEditCustomerPhone(e.target.value)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500 font-mono font-bold text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)]"
                      placeholder="01XXXXXXXXX"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Delivery Address *</label>
                    <textarea
                      required
                      rows={2}
                      value={editDeliveryAddress}
                      onChange={(e) => setEditDeliveryAddress(e.target.value)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500 text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] leading-normal"
                      placeholder="House, Road, Area, District"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Order Notes / Instructions</label>
                    <input
                      type="text"
                      value={editOrderNotes}
                      onChange={(e) => setEditOrderNotes(e.target.value)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs focus:outline-hidden focus:border-gold-500 text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)]"
                      placeholder="e.g. Call before delivery"
                    />
                  </div>
                </div>

                {/* Logistics & Fulfillment Card */}
                <div className="bg-[var(--color-surface-muted)]/55 p-4 rounded-2xl border border-[var(--color-border-primary)] space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-[var(--color-text-secondary)] pb-1 border-b border-[var(--color-border-primary)]">
                    <Truck size={13} className="text-gold-400" />
                    Logistics & Channel Info
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Selling Sub-Brand *</label>
                      <select
                        value={editSubBrand}
                        onChange={(e) => setEditSubBrand(e.target.value)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500 font-bold text-[var(--color-input-text)]"
                      >
                        {isLegacySatCode(editSubBrand) && (
                          <option value={editSubBrand} disabled>Legacy (SAT) — Historical Record</option>
                        )}
                        {activeAllowedBrands.map((sb) => (
                          <option key={sb.shortCode} value={sb.shortCode}>{sb.name} ({sb.shortCode})</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Sales Channel *</label>
                      <select
                        value={editSalesChannel}
                        onChange={(e) => setEditSalesChannel(e.target.value as any)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500 font-semibold text-[var(--color-input-text)]"
                      >
                        <option value="Facebook">Facebook</option>
                        <option value="TikTok">TikTok</option>
                        <option value="Instagram">Instagram</option>
                        <option value="Daraz">Daraz</option>
                        <option value="CartUp">CartUp</option>
                        <option value="Packly">Packly</option>
                        <option value="Direct/WhatsApp">Direct / WhatsApp</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Courier Partner *</label>
                    <select
                      value={editCourier}
                      onChange={(e) => setEditCourier(e.target.value as any)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500 font-semibold text-[var(--color-input-text)]"
                    >
                      <option value="CarryBee (Inside Dhaka)">CarryBee (Inside Dhaka)</option>
                      <option value="Steadfast (Outside Dhaka)">Steadfast (Outside Dhaka)</option>
                      <option value="Paperfly">Paperfly</option>
                      <option value="Hand to Hand">Hand to Hand</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Courier Tracking Code</label>
                    <input
                      type="text"
                      value={editCourierTrackingNumber}
                      onChange={(e) => setEditCourierTrackingNumber(e.target.value)}
                      className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm focus:outline-hidden focus:border-gold-500 font-mono font-bold text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)]"
                      placeholder="e.g. CB-893420 / STF-1934"
                    />
                  </div>
                </div>
              </div>

              {editingOrder.source === 'pre_order' && (
                <div className="p-3.5 bg-[var(--color-warning-bg)] border border-[var(--color-warning-border)] text-[var(--color-warning-text)] rounded-2xl text-xs font-medium">
                  <strong>Pre-Order Sale ({editingOrder.preOrderNumber || 'Converted'}):</strong> Item quantities, unit prices, discount, shipping charge, and verified advance totals are locked after conversion. You can update delivery address, courier, tracking code, and notes. Collect remaining balance via <strong>Due Payments</strong>.
                </div>
              )}

              {/* SECTION 2: Order Items & Pricing Table (Core Feature) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Package size={16} className="text-gold-400" />
                    <h4 className="font-black text-sm text-[var(--color-text-primary)] uppercase tracking-tight">
                      Order Items & Price Customization
                    </h4>
                  </div>
                  <span className="text-xs font-mono font-bold text-[var(--color-text-muted)]">
                    {editItems.length} {editItems.length === 1 ? 'item' : 'items'} in order
                  </span>
                </div>

                {/* Items List Table */}
                <div className="border border-[var(--color-border-primary)] rounded-2xl overflow-hidden bg-[var(--color-surface-card)]">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-[var(--color-table-header-bg)]/95 backdrop-blur-md">
                      <tr className="text-[11px] font-mono font-black uppercase text-[var(--color-table-header-text)] tracking-wider border-b border-[var(--color-border-primary)]">
                        <th className="py-2.5 px-3">Product & Variant</th>
                        <th className="py-2.5 px-3 text-center w-36">Unit Price (৳)</th>
                        <th className="py-2.5 px-3 text-center w-32">Qty</th>
                        <th className="py-2.5 px-3 text-right w-28">Subtotal</th>
                        <th className="py-2.5 px-2 text-center w-12"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border-subtle)] text-sm">
                      {editItems.map((item, idx) => {
                        const lineTotal = roundMoney2(Number(item.unitPrice || 0) * Number(item.qty || 1));
                        return (
                          <tr key={idx} className="hover:bg-[var(--color-table-row-hover)] transition-colors">
                            <td className="py-2.5 px-3">
                              <p className="font-bold text-[var(--color-text-primary)] leading-tight">{item.productName}</p>
                              <span className="text-xs text-[var(--color-text-muted)] font-mono">
                                Variant: <span className="text-gold-400 font-semibold">{item.variantLabel}</span>
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <div className="relative">
                                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] font-bold text-xs">৳</span>
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  disabled={editingOrder.source === 'pre_order'}
                                  value={item.unitPrice}
                                  onChange={(e) => handleUpdateEditItemPrice(idx, parseFloat(e.target.value) || 0)}
                                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-lg py-1 pl-6 pr-2 text-right text-xs font-mono font-black text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 disabled:opacity-50"
                                  title="Edit unit selling price"
                                />
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <div className="inline-flex items-center border border-[var(--color-border-primary)] rounded-lg overflow-hidden bg-[var(--color-input-bg)]">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateEditItemQty(idx, item.qty - 1)}
                                  disabled={item.qty <= 1 || editingOrder.source === 'pre_order'}
                                  className="px-2 py-1 hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)] disabled:opacity-30 cursor-pointer font-bold text-xs"
                                >
                                  -
                                </button>
                                <input
                                  type="number"
                                  min="1"
                                  disabled={editingOrder.source === 'pre_order'}
                                  value={item.qty}
                                  onChange={(e) => handleUpdateEditItemQty(idx, parseInt(e.target.value) || 1)}
                                  className="w-10 text-center py-1 text-xs font-mono font-bold text-[var(--color-input-text)] bg-transparent border-x border-[var(--color-border-primary)] focus:outline-hidden disabled:opacity-50"
                                />
                                <button
                                  type="button"
                                  disabled={editingOrder.source === 'pre_order'}
                                  onClick={() => handleUpdateEditItemQty(idx, item.qty + 1)}
                                  className="px-2 py-1 hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)] disabled:opacity-30 cursor-pointer font-bold text-xs"
                                >
                                  +
                                </button>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-black text-gold-400">
                              ৳{lineTotal.toLocaleString()}
                            </td>
                            <td className="py-2.5 px-2 text-center">
                              <button
                                type="button"
                                disabled={editingOrder.source === 'pre_order'}
                                onClick={() => handleRemoveEditItem(idx)}
                                title="Remove line item"
                                className="p-1.5 text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] rounded-lg transition-colors cursor-pointer disabled:opacity-30"
                              >
                                <Trash2 size={14} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Quick Add Extra Products to Order */}
                {editingOrder.source !== 'pre_order' && (
                <div className="bg-[var(--color-surface-muted)]/45 p-3.5 rounded-2xl border border-dashed border-[var(--color-border-primary)] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[var(--color-text-primary)] uppercase tracking-wide flex items-center gap-1">
                      <Plus size={13} className="text-gold-400" />
                      Add Product to Order (অর্ডারে নতুন পণ্য যোগ করুন)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                    <div className="sm:col-span-4">
                      <label className="block text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-0.5">Select Product</label>
                      <select
                        value={editAddItemProductId}
                        onChange={(e) => {
                          const pid = e.target.value;
                          setEditAddItemProductId(pid);
                          const prod = products.find(p => p.id === pid);
                          const avail = getActiveVariants(prod);
                          if (prod) {
                            if (avail.length > 0) {
                              setEditAddItemVariantId(avail[0].id);
                              setEditAddItemPrice(resolveVariantSellingPrice(prod, avail[0]));
                            } else {
                              setEditAddItemVariantId('');
                              setEditAddItemPrice(prod.sellingPrice || 0);
                            }
                          } else {
                            setEditAddItemVariantId('');
                            setEditAddItemPrice(0);
                          }
                        }}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-2.5 text-xs focus:outline-hidden focus:border-gold-500 text-[var(--color-input-text)]"
                      >
                        <option value="">-- Choose Product --</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.sku || 'No SKU'})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sm:col-span-3">
                      <label className="block text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-0.5">Variant</label>
                      <select
                        value={editAddItemVariantId}
                        onChange={(e) => {
                          const vid = e.target.value;
                          setEditAddItemVariantId(vid);
                          const prod = products.find(p => p.id === editAddItemProductId);
                          const v = prod?.variants.find(item => item.id === vid);
                          if (prod && v) {
                            setEditAddItemPrice(resolveVariantSellingPrice(prod, v));
                          }
                        }}
                        disabled={!editAddItemProductId}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-2.5 text-xs focus:outline-hidden focus:border-gold-500 text-[var(--color-input-text)] disabled:opacity-50"
                      >
                        <option value="">-- Choose Variant --</option>
                        {getActiveVariants(products.find(p => p.id === editAddItemProductId)).map((v) => {
                          const prod = products.find(p => p.id === editAddItemProductId);
                          return (
                            <option key={v.id} value={v.id}>
                              {formatVariantLabel(v)} • ৳{resolveVariantSellingPrice(prod, v).toLocaleString()} (Stock: {v.stock})
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-0.5">Unit Price (৳)</label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={editAddItemPrice}
                        onChange={(e) => setEditAddItemPrice(parseFloat(e.target.value) || 0)}
                        placeholder="৳ Price"
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-2.5 text-xs font-mono font-bold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                      />
                    </div>

                    <div className="sm:col-span-1">
                      <label className="block text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-0.5">Qty</label>
                      <input
                        type="number"
                        min="1"
                        value={editAddItemQty}
                        onChange={(e) => setEditAddItemQty(parseInt(e.target.value) || 1)}
                        className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-2 text-xs font-mono font-bold text-[var(--color-input-text)] text-center focus:outline-hidden focus:border-gold-500"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <button
                        type="button"
                        onClick={handleAddEditItemToOrder}
                        disabled={!editAddItemProductId || !editAddItemVariantId}
                        className="sm-btn-press w-full py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg disabled:opacity-40 font-black text-xs rounded-xl shadow-xs transition-all cursor-pointer flex items-center justify-center gap-1"
                      >
                        <Plus size={13} /> Add Line
                      </button>
                    </div>
                  </div>
                </div>
                )}
              </div>

              {/* SECTION 3: Financial & Payment Recalculations */}
              <div className="bg-[var(--color-surface-muted)]/80 border border-gold-500/35 text-[var(--color-text-primary)] p-5 rounded-2xl space-y-4">
                <div className="flex items-center justify-between border-b border-[var(--color-border-primary)] pb-2">
                  <span className="text-xs font-mono font-black uppercase text-gold-400 tracking-wider flex items-center gap-1.5">
                    <DollarSign size={14} /> Financial Summary & Billing
                  </span>
                  <span className="text-xs font-mono text-[var(--color-text-muted)]">All amounts in BDT (৳)</span>
                </div>

                {(() => {
                  const subtotal = roundMoney2(
                    editItems.reduce(
                      (acc, it) => roundMoney2(acc + roundMoney2(Number(it.unitPrice || 0) * Number(it.qty || 1))),
                      0
                    )
                  );
                  const ship = roundMoney2(parseFloat(editShippingCharge) || 0);
                  const disc = roundMoney2(parseFloat(editDiscountAmount) || 0);
                  const paid = roundMoney2(parseFloat(editAmountPaid) || 0);
                  const grandTotal = Math.max(0, roundMoney2(subtotal + ship - disc));
                  const due = Math.max(0, roundMoney2(grandTotal - paid));

                  return (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      {/* Left: Calculation inputs */}
                      <div className="space-y-2.5 font-mono text-xs">
                        <div className="flex justify-between items-center text-[var(--color-text-secondary)]">
                          <span>Items Subtotal:</span>
                          <strong className="text-[var(--color-text-primary)] text-sm">৳{subtotal.toLocaleString()}</strong>
                        </div>

                        <div className="flex justify-between items-center gap-2">
                          <label className="text-[var(--color-text-secondary)]">Delivery / Shipping Charge (৳):</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            disabled={editingOrder.source === 'pre_order'}
                            value={editShippingCharge}
                            onChange={(e) => setEditShippingCharge(e.target.value)}
                            className="w-28 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-lg py-1 px-2 text-right text-[var(--color-input-text)] font-mono font-bold focus:outline-hidden focus:border-gold-500 text-xs disabled:opacity-50"
                          />
                        </div>

                        <div className="flex justify-between items-center gap-2">
                          <label className="text-[var(--color-text-secondary)]">Special Discount (৳):</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            disabled={editingOrder.source === 'pre_order'}
                            value={editDiscountAmount}
                            onChange={(e) => setEditDiscountAmount(e.target.value)}
                            className="w-28 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-lg py-1 px-2 text-right text-[var(--color-success-text)] font-mono font-bold focus:outline-hidden focus:border-gold-500 text-xs disabled:opacity-50"
                          />
                        </div>

                        <div className="flex justify-between items-center pt-2 border-t border-[var(--color-border-primary)] font-sans">
                          <span className="text-xs uppercase font-bold text-[var(--color-text-secondary)]">Grand Total Amount:</span>
                          <AnimatedNumber value={grandTotal} prefix="৳" className="text-base font-black text-gold-400 font-mono" />
                        </div>
                      </div>

                      {/* Right: Payment status and collection */}
                      <div className="space-y-2.5 font-mono text-xs border-t md:border-t-0 md:border-l border-[var(--color-border-primary)] md:pl-5 pt-3 md:pt-0">
                        <div className="flex justify-between items-center gap-2">
                          <label className="text-[var(--color-text-secondary)]">Amount Paid (৳):</label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            disabled={editingOrder.source === 'pre_order'}
                            value={editAmountPaid}
                            onChange={(e) => setEditAmountPaid(e.target.value)}
                            className="w-28 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-lg py-1 px-2 text-right text-[var(--color-success-text)] font-mono font-bold focus:outline-hidden focus:border-gold-500 text-xs disabled:opacity-50"
                          />
                        </div>

                        <div className="flex justify-between items-center text-[var(--color-text-secondary)]">
                          <span>Outstanding Due (৳):</span>
                          <strong className={`text-sm font-mono font-black ${due === 0 ? 'text-[var(--color-success-text)]' : 'text-[var(--color-danger-text)]'}`}>
                            ৳{due.toLocaleString()}
                          </strong>
                        </div>

                        <div className="grid grid-cols-2 gap-2 pt-1">
                          <div>
                            <label className="block text-[10px] uppercase text-[var(--color-text-muted)] font-sans font-bold mb-1">Payment Method</label>
                            <select
                              value={editPaymentMethod}
                              onChange={(e) => setEditPaymentMethod(e.target.value as any)}
                              className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-lg py-1.5 px-2 text-xs text-[var(--color-input-text)] font-sans focus:outline-hidden focus:border-gold-500"
                            >
                              <option value="Cash">Cash received (deposited to City Bank)</option>
                              <option value="bKash">bKash (MFS)</option>
                              <option value="Nagad">Nagad (MFS)</option>
                              <option value="Bank Transfer">Bank Transfer</option>
                            </select>
                          </div>

                          <div>
                            <label className="block text-[10px] uppercase text-[var(--color-text-muted)] font-sans font-bold mb-1">Payment Status</label>
                            <select
                              value={editPaymentStatus}
                              onChange={(e) => setEditPaymentStatus(e.target.value as any)}
                              className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-lg py-1.5 px-2 text-xs font-sans font-bold text-gold-400 focus:outline-hidden focus:border-gold-500"
                            >
                              <option value="Paid">Paid (পরিশোধিত)</option>
                              <option value="Partial">Partial (আংশিক)</option>
                              <option value="Due">Due (বকেয়া)</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Modal Footer Controls */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--color-border-primary)]">
                <button
                  type="button"
                  onClick={() => {
                    setShowEditModal(false);
                    setEditingOrder(null);
                  }}
                  className="px-5 py-2.5 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] text-xs font-bold uppercase rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="sm-btn-press px-6 py-2.5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-xs font-black uppercase tracking-wider rounded-xl shadow-md transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                >
                  {submitting ? (
                    <>Saving Changes...</>
                  ) : (
                    <>
                      <Check size={15} /> Save Changes (পরিবর্তন সংরক্ষণ করুন)
                    </>
                  )}
                </button>
              </div>

            </form>
          </div>
        </div>
        )}
      </SafeModalPortal>

    {/* Payment Record Modal */}
    <SafeModalPortal
      isOpen={Boolean(showPaymentModal && selectedOrder)}
      disableClose={paymentSubmitting}
      fallbackTitle="পেমেন্ট ফর্ম দেখানো যায়নি"
      onClose={() => {
        if (paymentSubmitting) return;
        setShowPaymentModal(false);
        setPaymentAmount('');
      }}
    >
      {selectedOrder && (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-50 bg-[var(--color-overlay)] backdrop-blur-sm flex items-center justify-center p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && !paymentSubmitting) {
            setShowPaymentModal(false);
            setPaymentAmount('');
          }
        }}
      >
        <div className="sm-glass-card sm-modal-enter rounded-3xl w-full max-w-md p-6 shadow-2xl space-y-4">
          <div className="flex justify-between items-center pb-3 border-b border-[var(--color-border-primary)]">
            <h3 className="text-sm font-bold text-[var(--color-text-primary)] uppercase tracking-tight flex items-center gap-1.5">
              <DollarSign size={16} className="text-gold-400" />
              Record Cash Collection
            </h3>
            <button 
              onClick={() => {
                setShowPaymentModal(false);
                setPaymentAmount('');
              }} 
              className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          <form onSubmit={handleRecordPaymentSubmit} className="space-y-4">
            <div className="bg-[var(--color-surface-muted)]/60 p-4 rounded-2xl space-y-1.5 text-sm text-[var(--color-text-secondary)] border border-[var(--color-border-primary)]">
              <div className="flex justify-between">
                <span>Customer:</span>
                <strong className="text-[var(--color-text-primary)]">{selectedOrder.customerName}</strong>
              </div>
              <div className="flex justify-between">
                <span>Outstanding Due:</span>
                <strong className="text-[var(--color-danger-text)] font-mono">৳{selectedOrder.amountDue.toLocaleString()}</strong>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Collection Amount (৳) *</label>
              <input
                type="number"
                step="any"
                required
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                max={selectedOrder.amountDue}
                min="1"
                placeholder={`Max ৳${selectedOrder.amountDue}`}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500 text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] font-mono font-bold"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">Payment Gateway / Method *</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as any)}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2.5 px-3 text-sm focus:outline-hidden focus:border-gold-500 text-[var(--color-input-text)] font-semibold"
              >
                <option value="Cash">Cash received (deposited to City Bank)</option>
                <option value="bKash">bKash (MFS)</option>
                <option value="Nagad">Nagad (MFS)</option>
                <option value="Bank">Direct Bank Transfer</option>
              </select>
              {!computeStaffCourierDue(selectedOrder).isOwnDelivery && (
                <p className="text-[11px] text-[var(--color-warning-text)]">
                  For external courier COD collected by rider, use <strong>Finance → Courier Settlement</strong> instead of Cash here.
                </p>
              )}
            </div>

            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowPaymentModal(false);
                  setPaymentAmount('');
                }}
                className="py-2.5 px-4 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] text-sm font-bold rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={paymentSubmitting}
                className="sm-btn-press py-2.5 px-5 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg text-sm font-black rounded-xl shadow-md cursor-pointer flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                {paymentSubmitting ? 'Recording...' : 'Submit Payment'}
                <ChevronRight size={13} />
              </button>
            </div>
          </form>
        </div>
      </div>
      )}
    </SafeModalPortal>

    <SafeModalPortal
      isOpen={Boolean(confirmDialog?.isOpen)}
      fallbackTitle="কনফার্মেশন দেখানো যায়নি"
      onClose={() => setConfirmDialog(null)}
    >
      {confirmDialog && (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget) setConfirmDialog(null);
        }}
      >
        <div className="sm-glass-card sm-modal-enter rounded-2xl p-6 max-w-sm w-full space-y-4 shadow-xl">
          <div className="space-y-1.5">
            <h3 className="text-sm font-black text-[var(--color-text-primary)] font-sans uppercase tracking-wide">{confirmDialog.title}</h3>
            <p className="text-sm text-[var(--color-text-secondary)] leading-relaxed font-sans">{confirmDialog.message}</p>
          </div>
          <div className="flex gap-2.5 justify-end">
            <button
              type="button"
              onClick={() => setConfirmDialog(null)}
              className="px-4 py-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] rounded-xl text-sm font-bold transition-all cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                confirmDialog.onConfirm();
              }}
              className="sm-btn-press px-4 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-sm font-black transition-all shadow-md cursor-pointer"
            >
              Confirm
            </button>
          </div>
        </div>
      </div>
      )}
    </SafeModalPortal>

    {/* Delete Payment Entry Confirmation Modal */}
    <SafeModalPortal
      isOpen={Boolean(paymentToDelete)}
      fallbackTitle="পেমেন্ট ডিলিট ডায়ালগ দেখানো যায়নি"
      onClose={() => setPaymentToDelete(null)}
    >
      {paymentToDelete && (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget) setPaymentToDelete(null);
        }}
      >
        <div className="sm-glass-card sm-modal-enter rounded-2xl p-6 max-w-sm w-full space-y-4 shadow-xl">
          <div className="flex items-start gap-3">
            <div className="p-2.5 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] rounded-xl shrink-0">
              <AlertCircle size={20} />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-black text-[var(--color-text-primary)] uppercase tracking-wide">
                Delete Payment Entry
              </h3>
              <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
                Are you sure you want to delete this payment record of <strong className="text-[var(--color-text-primary)]">৳{paymentToDelete.amount.toLocaleString()}</strong> ({paymentToDelete.method})? The customer's due balance will be restored automatically.
              </p>
            </div>
          </div>
          {isSuperAdmin && (
            <div>
              <label className="block text-[10px] font-bold uppercase text-[var(--color-text-muted)] mb-1">
                Super Admin Overdraft Override Reason (only if reversal drops account &lt; ৳0)
              </label>
              <input
                type="text"
                value={deletePaymentOverdraftReason}
                onChange={(e) => setDeletePaymentOverdraftReason(e.target.value)}
                placeholder="Leave blank unless forcing negative balance..."
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
              />
            </div>
          )}
          <div className="flex gap-2.5 justify-end pt-2 border-t border-[var(--color-border-primary)]">
            <button
              type="button"
              onClick={() => setPaymentToDelete(null)}
              className="px-4 py-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] rounded-xl text-xs font-bold transition-all cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmDeletePaymentEntry}
              className="sm-btn-press px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold transition-all shadow-md cursor-pointer flex items-center gap-1.5"
            >
              <Trash2 size={12} />
              Delete Entry
            </button>
          </div>
        </div>
      </div>
      )}
    </SafeModalPortal>

    {/* Admin Delivery Override Modal for Pre-Orders with Remaining Due */}
    <SafeModalPortal
      isOpen={Boolean(deliveryOverrideModal.open && selectedOrder)}
      disableClose={submitting}
      fallbackTitle="ওভাররাইড ডায়ালগ দেখানো যায়নি"
      onClose={() => {
        if (submitting) return;
        setDeliveryOverrideModal({ open: false, reason: '' });
      }}
    >
      {selectedOrder && (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget && !submitting) {
            setDeliveryOverrideModal({ open: false, reason: '' });
          }
        }}
      >
        <div className="sm-glass-card sm-modal-enter rounded-2xl p-6 max-w-md w-full space-y-4 shadow-xl">
          <div className="space-y-1.5">
            <h3 className="text-sm font-black text-[var(--color-text-primary)] uppercase tracking-wide">
              Admin Override: Deliver with Remaining Due
            </h3>
            <p className="text-xs text-[var(--color-text-secondary)] leading-relaxed">
              Pre-Order <strong className="text-[var(--color-text-primary)]">{selectedOrder.preOrderNumber || selectedOrder.id}</strong> still has <strong className="text-[var(--color-danger-text)]">৳{Number(selectedOrder.amountDue || 0).toLocaleString()}</strong> unpaid balance. Provide a mandatory audit reason to mark it Delivered anyway.
            </p>
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase text-[var(--color-text-muted)] mb-1">Override Reason *</label>
            <textarea
              rows={2}
              value={deliveryOverrideModal.reason}
              onChange={(e) => setDeliveryOverrideModal((prev) => ({ ...prev, reason: e.target.value }))}
              placeholder="e.g., Corporate credit approved by Director / COD hand-over confirmation pending"
              className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 py-2 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
            />
          </div>
          <div className="flex gap-2.5 justify-end">
            <button
              type="button"
              onClick={() => setDeliveryOverrideModal({ open: false, reason: '' })}
              className="px-4 py-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] rounded-xl text-xs font-bold cursor-pointer transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!deliveryOverrideModal.reason.trim() || submitting}
              onClick={async () => {
                const reason = deliveryOverrideModal.reason.trim();
                if (!reason || !selectedOrder) return;
                setDeliveryOverrideModal({ open: false, reason: '' });
                setSubmitting(true);
                setError('');
                setSuccess('');
                try {
                  const oldStatus = selectedOrder.status;
                  const updatedStatusHistory: OrderStatusHistory[] = [
                    ...selectedOrder.statusHistory,
                    {
                      status: 'Delivered',
                      timestamp: Date.now(),
                      changedBy: `${user?.name || user?.email || 'Admin'} (Override: ${reason})`,
                    },
                  ];
                  const updatedOrder: Order = {
                    ...selectedOrder,
                    status: 'Delivered',
                    statusHistory: updatedStatusHistory,
                  };
                  await updateOrderAndHandleStock(
                    selectedOrder.id,
                    updatedOrder,
                    oldStatus,
                    user?.id || 'sys',
                    user?.name || 'Admin'
                  );
                  await recalculateCustomerStats(selectedOrder.customerId);
                  setSuccess(`Order delivered with Admin override logged.`);
                  setSelectedOrder(updatedOrder);
                  setOrders(prev => prev.map(o => o.id === updatedOrder.id ? updatedOrder : o));
                } catch (err: any) {
                  const msg = `Could not deliver order: ${err?.message || err}`;
                  setError(msg);
                  showToast(msg, 'error');
                } finally {
                  setSubmitting(false);
                }
              }}
              className="sm-btn-press px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold cursor-pointer transition-colors"
            >
              Confirm Delivery Override
            </button>
          </div>
        </div>
      </div>
      )}
    </SafeModalPortal>

    {/* Super Admin: Pay Courier Fee Modal */}
    <SafeModalPortal
      isOpen={Boolean(payCourierModalOpen && selectedOrder)}
      disableClose={payCourierSubmitting}
      fallbackTitle="কুরিয়ার ফি ফর্ম দেখানো যায়নি"
      onClose={() => {
        if (payCourierSubmitting) return;
        setPayCourierModalOpen(false);
      }}
    >
      {selectedOrder && (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-[100] bg-[var(--color-overlay)] backdrop-blur-sm flex items-center justify-center p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && !payCourierSubmitting) {
            setPayCourierModalOpen(false);
          }
        }}
      >
        <div className="sm-glass-card sm-modal-enter rounded-3xl w-full max-w-md p-6 shadow-2xl space-y-4">
          <div className="flex justify-between items-center pb-3 border-b border-[var(--color-border-primary)]">
            <h3 className="text-sm font-bold text-[var(--color-text-primary)] uppercase tracking-tight flex items-center gap-1.5">
              <Truck size={16} className="text-[var(--color-info-text)]" />
              Pay Courier Fee
            </h3>
            <button
              type="button"
              onClick={() => setPayCourierModalOpen(false)}
              className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          <form onSubmit={handleSubmitPayCourierFee} className="space-y-3.5 text-xs">
            <div className="bg-[var(--color-surface-muted)]/60 p-3 rounded-2xl border border-[var(--color-border-primary)] space-y-1 text-[var(--color-text-secondary)]">
              <div className="flex justify-between">
                <span>Order:</span>
                <strong className="font-mono text-gold-400">#{selectedOrder.id.substring(0, 8).toUpperCase()}</strong>
              </div>
              <div className="flex justify-between">
                <span>Customer / Courier:</span>
                <strong className="text-[var(--color-text-primary)]">{selectedOrder.customerName} ({selectedOrder.courier})</strong>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Actual Courier Fee (৳) *</label>
              <input
                type="number"
                step="any"
                min="0.01"
                required
                value={payCourierFeeInput}
                onChange={(e) => setPayCourierFeeInput(e.target.value)}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm font-mono font-bold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Pay From Account *</label>
              <select
                value={payCourierAccountId}
                onChange={(e) => setPayCourierAccountId(e.target.value)}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-xs font-semibold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              >
                {finAccounts.length > 0 ? (
                  finAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} (৳{Number(acc.currentBalance || 0).toFixed(2)}){acc.currentBalance < 0 ? ' — NEGATIVE' : ''}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="city_bank">City Bank</option>
                    <option value="bkash">bKash</option>
                    <option value="nagad">Nagad</option>
                  </>
                )}
              </select>
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Payment Date *</label>
              <input
                type="date"
                required
                value={payCourierDate}
                onChange={(e) => setPayCourierDate(e.target.value)}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-xs font-mono text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Note (Optional)</label>
              <input
                type="text"
                value={payCourierNote}
                onChange={(e) => setPayCourierNote(e.target.value)}
                placeholder="e.g., Paid Carrybee fee from City Bank"
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">
                Super Admin Overdraft Override (only if balance drops &lt; ৳0)
              </label>
              <input
                type="text"
                value={payCourierOverdraftReason}
                onChange={(e) => setPayCourierOverdraftReason(e.target.value)}
                placeholder="Leave blank unless intentionally forcing negative balance..."
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--color-border-primary)]">
              <button
                type="button"
                onClick={() => setPayCourierModalOpen(false)}
                className="px-4 py-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] rounded-xl font-bold cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={payCourierSubmitting}
                className="sm-btn-press px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl font-bold cursor-pointer transition-colors"
              >
                {payCourierSubmitting ? 'Posting...' : 'Confirm & Post Fee'}
              </button>
            </div>
          </form>
        </div>
      </div>
      )}
    </SafeModalPortal>

    {/* Super Admin: Return Courier Cost Modal */}
    <SafeModalPortal
      isOpen={Boolean(returnCostModalOpen && selectedOrder)}
      disableClose={returnCostSubmitting}
      fallbackTitle="রিটার্ন কুরিয়ার খরচ ফর্ম দেখানো যায়নি"
      onClose={() => {
        if (returnCostSubmitting) return;
        setReturnCostModalOpen(false);
      }}
    >
      {selectedOrder && (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-[100] bg-[var(--color-overlay)] backdrop-blur-sm flex items-center justify-center p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && !returnCostSubmitting) {
            setReturnCostModalOpen(false);
          }
        }}
      >
        <div className="sm-glass-card sm-modal-enter rounded-3xl w-full max-w-md p-6 shadow-2xl space-y-4">
          <div className="flex justify-between items-center pb-3 border-b border-[var(--color-border-primary)]">
            <h3 className="text-sm font-bold text-[var(--color-text-primary)] uppercase tracking-tight flex items-center gap-1.5">
              <RotateCcw size={16} className="text-[var(--color-danger-text)]" />
              Return Courier Cost
            </h3>
            <button
              type="button"
              onClick={() => setReturnCostModalOpen(false)}
              className="text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          <form onSubmit={handleSubmitReturnCost} className="space-y-3.5 text-xs">
            <div className="bg-[var(--color-surface-muted)]/60 p-3 rounded-2xl border border-[var(--color-border-primary)] space-y-1 text-[var(--color-text-secondary)]">
              <div className="flex justify-between">
                <span>Order:</span>
                <strong className="font-mono text-gold-400">#{selectedOrder.id.substring(0, 8).toUpperCase()}</strong>
              </div>
              <div className="text-[11px] text-[var(--color-text-muted)]">
                Debits <strong>Return Courier Cost (5260)</strong> and credits either your paying account or <strong>Courier Payable (2300)</strong>.
              </div>
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Return Courier Cost (৳) *</label>
              <input
                type="number"
                step="any"
                min="0.01"
                required
                value={returnCostAmount}
                onChange={(e) => setReturnCostAmount(e.target.value)}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-sm font-mono font-bold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Settlement Source *</label>
              <select
                value={returnCostAccountId}
                onChange={(e) => setReturnCostAccountId(e.target.value)}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-xs font-semibold text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              >
                <option value="courier_payable">Owed to Courier (Credit Courier Payable 2300)</option>
                {finAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    Paid now from {acc.name} (৳{Number(acc.currentBalance || 0).toFixed(2)}){acc.currentBalance < 0 ? ' — NEGATIVE' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Date *</label>
              <input
                type="date"
                required
                value={returnCostDate}
                onChange={(e) => setReturnCostDate(e.target.value)}
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-xs font-mono text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">Note (Optional)</label>
              <input
                type="text"
                value={returnCostNote}
                onChange={(e) => setReturnCostNote(e.target.value)}
                placeholder="e.g., Carrybee return charge"
                className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
              />
            </div>

            {returnCostAccountId !== 'courier_payable' && (
              <div>
                <label className="block font-semibold text-[var(--color-text-secondary)] mb-1">
                  Super Admin Overdraft Override (only if balance drops &lt; ৳0)
                </label>
                <input
                  type="text"
                  value={returnCostOverdraftReason}
                  onChange={(e) => setReturnCostOverdraftReason(e.target.value)}
                  placeholder="Leave blank unless intentionally forcing negative balance..."
                  className="w-full bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-1.5 px-3 text-xs text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] focus:outline-hidden focus:border-gold-500"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--color-border-primary)]">
              <button
                type="button"
                onClick={() => setReturnCostModalOpen(false)}
                className="px-4 py-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] rounded-xl font-bold cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={returnCostSubmitting}
                className="sm-btn-press px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-xl font-bold cursor-pointer transition-colors"
              >
                {returnCostSubmitting ? 'Posting...' : 'Record Return Cost'}
              </button>
            </div>
          </form>
        </div>
      </div>
      )}
    </SafeModalPortal>

    </div>
  );
}
