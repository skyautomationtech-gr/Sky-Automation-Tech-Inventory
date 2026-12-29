import React, { useState, useEffect, useRef, useMemo } from 'react';
import SafeModalPortal from './SafeModalPortal';
import { 
  Search, 
  X, 
  ArrowRight, 
  Package, 
  ShoppingBag, 
  Receipt, 
  Contact, 
  Truck, 
  Users, 
  LayoutDashboard, 
  ShieldCheck, 
  Settings, 
  Sparkles, 
  PlusCircle, 
  ArrowUpDown, 
  Clock,
  CheckCircle2,
  LogOut,
  Moon,
  Sun,
  Layers,
  Tag,
  Plane
} from 'lucide-react';
import { UserProfile, Product, Order, Invoice, Customer, Supplier, RolePermissionsMap, PreOrder } from '../types';
import { imgUrl } from '../utils/imgUrl';
import { 
  getOrders, 
  getCustomers, 
  getInvoices, 
  getSuppliers, 
  getAllUsers, 
  getCategories, 
  getBrands,
  getProductsPage,
  localStore,
} from '../firebase/db';
import { isBreakerOrQuotaStopError } from '../firebase/meteredFirestore';
import { searchPreOrdersForCommandPalette } from '../firebase/preOrderDb';
import {
  PRE_ORDER_NAV_ITEMS,
  formatBDT,
  formatPreOrderProductLabel,
  hasPermission,
  isPreOrderAdminRole,
  isPreOrderTab,
  normalizePreOrderItems,
} from '../preOrders/constants';
import { buildSidebarGroups } from '../navigation/sidebarConfig';
import { FINANCE_TAB_REGISTRY } from '../finance/tabRegistry';
import { formatBrandBadgeMeta, getUserAllowedSubBrandIds } from '../utils/subBrands';
import {
  doesProductMatchQuery,
  formatPriceRange,
  getProductSellingPriceRange,
} from '../utils/productVariants';

interface GlobalSearchPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (tab: string, subAction?: string, initialId?: string | null) => void;
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  products: Product[];
  onToggleTheme?: () => void;
  onLogout?: () => void;
}

type FilterCategory = 'all' | 'pages' | 'preorders' | 'products' | 'orders' | 'invoices' | 'people' | 'actions';

export const GlobalSearchPalette: React.FC<GlobalSearchPaletteProps> = ({
  isOpen,
  onClose,
  onNavigate,
  user,
  rolePermissions = null,
  products = [],
  onToggleTheme,
  onLogout,
}) => {
  const [query, setQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterCategory>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [cloudEntity, setCloudEntity] = useState<'orders' | 'preorders' | 'products' | 'invoices' | 'customers' | 'suppliers'>('orders');
  const [loadedEntities, setLoadedEntities] = useState<Record<string, boolean>>({});

  // Lazy loaded supplementary data caches
  const [lazyProducts, setLazyProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [preOrders, setPreOrders] = useState<PreOrder[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [staffUsers, setStaffUsers] = useState<UserProfile[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [brands, setBrands] = useState<any[]>([]);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(`sat_recent_searches_${user?.id || 'guest'}`);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const inputRef = useRef<HTMLInputElement>(null);
  const resultsContainerRef = useRef<HTMLDivElement>(null);
  const lastLoadedAtRef = useRef<number>(0);

  const isSuperAdmin = user?.role === 'superadmin';
  const isPrivileged = isSuperAdmin || user?.role === 'admin';
  const canViewPreOrders = hasPermission(user, rolePermissions, 'preOrderView');
  const canViewSupplier = hasPermission(user, rolePermissions, 'preOrderSupplier') || isPreOrderAdminRole(user?.role);
  const allowedSubBrands = useMemo<string[] | undefined>(() => {
    if (!user || isPrivileged) return undefined; // Admin/SuperAdmin see all active & legacy pre-orders
    return getUserAllowedSubBrandIds(user);
  }, [user?.id, isPrivileged, (user?.subBrandAccess || []).join(',')]);
  const allowedSubBrandsKey = allowedSubBrands ? allowedSubBrands.join(',') : '';

  useEffect(() => {
    if (activeFilter === 'preorders' && canViewPreOrders) setCloudEntity('preorders');
    else if (activeFilter === 'products') setCloudEntity('products');
    else if (activeFilter === 'orders') setCloudEntity('orders');
    else if (activeFilter === 'invoices') setCloudEntity('invoices');
    else if (activeFilter === 'people') setCloudEntity('customers');
  }, [activeFilter, canViewPreOrders]);

  const loadCloudSearchEntity = React.useCallback(async (
    entity: 'orders' | 'preorders' | 'products' | 'invoices' | 'customers' | 'suppliers',
    force: boolean = false
  ) => {
    setLoading(true);
    setCloudError(null);
    const rethrowBreaker = (err: unknown) => {
      if (isBreakerOrQuotaStopError(err)) throw err;
      return [];
    };
    try {
      if (entity === 'products') {
        if (products.length > 0 && !force) {
          setLoadedEntities((prev) => ({ ...prev, products: true }));
          return;
        }
        const cached = !force ? localStore.getFresh<Product[]>('products_active', 5 * 60_000) : null;
        if (cached && cached.length > 0) {
          setLazyProducts(cached.slice(0, 60));
        } else {
          const prods = await getProductsPage({ pageSize: 30, archived: false })
            .then((p) => p.items)
            .catch(rethrowBreaker);
          if (prods && prods.length > 0) setLazyProducts(prods);
        }
        setLoadedEntities((prev) => ({ ...prev, products: true }));
      } else if (entity === 'orders') {
        const cached = !force ? localStore.getFresh<Order[]>('orders', 5 * 60_000) : null;
        if (cached && cached.length > 0) {
          setOrders(cached.slice(0, 60));
        } else {
          const ord = await getOrders({ limitCount: 60 }).catch(rethrowBreaker);
          setOrders(ord || []);
        }
        setLoadedEntities((prev) => ({ ...prev, orders: true }));
      } else if (entity === 'preorders') {
        if (!canViewPreOrders) return;
        const poList = await searchPreOrdersForCommandPalette(allowedSubBrands, 60).catch(rethrowBreaker);
        setPreOrders(poList || []);
        setLoadedEntities((prev) => ({ ...prev, preorders: true }));
      } else if (entity === 'invoices') {
        const cached = !force ? localStore.getFresh<Invoice[]>('invoices', 5 * 60_000) : null;
        if (cached && cached.length > 0) {
          setInvoices(cached.slice(0, 60));
        } else {
          const inv = await getInvoices({ limitCount: 60 }).catch(rethrowBreaker);
          setInvoices(inv || []);
        }
        setLoadedEntities((prev) => ({ ...prev, invoices: true }));
      } else if (entity === 'customers') {
        const cached = !force ? localStore.getFresh<Customer[]>('customers', 5 * 60_000) : null;
        if (cached && cached.length > 0) {
          setCustomers(cached.slice(0, 60));
        } else {
          const cust = await getCustomers({ limitCount: 60 }).catch(rethrowBreaker);
          setCustomers(cust || []);
        }
        setLoadedEntities((prev) => ({ ...prev, customers: true }));
      } else if (entity === 'suppliers') {
        const cached = !force ? localStore.getFresh<Supplier[]>('suppliers', 5 * 60_000) : null;
        if (cached && cached.length > 0) {
          setSuppliers(cached);
        } else {
          const sup = await getSuppliers().catch(rethrowBreaker);
          setSuppliers(sup || []);
        }
        setLoadedEntities((prev) => ({ ...prev, suppliers: true }));
      }
      lastLoadedAtRef.current = Date.now();
    } catch (e: any) {
      console.warn('Global search data load notice:', e);
      if (isBreakerOrQuotaStopError(e)) {
        setCloudError(e?.message || 'Firestore circuit breaker stopped repeated search reads.');
      }
    } finally {
      setLoading(false);
    }
  }, [canViewPreOrders, allowedSubBrandsKey, products.length]);

  // Populate immediately from local caches on palette open (0 Firestore reads until user requests cloud records)
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 50);
      if (products.length === 0) {
        setLazyProducts(localStore.get<Product[]>('products_active')?.slice(0, 30) || []);
      }
      setOrders(localStore.get<Order[]>('orders')?.slice(0, 60) || []);
      setInvoices(localStore.get<Invoice[]>('invoices')?.slice(0, 60) || []);
      setCustomers(localStore.get<Customer[]>('customers')?.slice(0, 60) || []);
      setSuppliers(localStore.get<Supplier[]>('suppliers') || []);
      setStaffUsers(isPrivileged ? (localStore.get<UserProfile[]>('all_users') || []) : []);
      setCategories(localStore.get<any[]>('categories') || []);
      setBrands(localStore.get<any[]>('brands') || []);
    } else {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isOpen, isPrivileged, user?.id]);

  const saveRecentSearch = (searchTerm: string) => {
    if (!searchTerm.trim()) return;
    try {
      const updated = [searchTerm, ...recentSearches.filter(s => s !== searchTerm)].slice(0, 5);
      setRecentSearches(updated);
      localStorage.setItem(`sat_recent_searches_${user?.id || 'guest'}`, JSON.stringify(updated));
    } catch {}
  };

  // 1. Pages / Modules (mirrors restructured Sidebar groups & sub-items)
  const pageResults = useMemo(() => {
    if (activeFilter !== 'all' && activeFilter !== 'pages') return [];
    const groups = buildSidebarGroups({ user, rolePermissions });
    const entries: Array<{
      id: string;
      label: string;
      groupTitle: string;
      icon: React.ComponentType<{ size?: number; className?: string }>;
      tab: string;
      subAction?: string;
      keywords: string;
    }> = [];

    groups.forEach((group) => {
      if (group.singleTab) {
        entries.push({
          id: group.id,
          label: group.title,
          groupTitle: group.title,
          icon: group.icon,
          tab: group.singleTab,
          keywords: `${group.title} ${group.singleTab}`,
        });
      } else {
        group.items.forEach((item) => {
          entries.push({
            id: item.id,
            label: item.label,
            groupTitle: group.title,
            icon: group.icon,
            tab: item.tab,
            subAction: item.subAction,
            keywords: `${item.label} ${group.title} ${item.tab} ${item.subAction || ''} ${item.keywords || ''}`,
          });
        });
      }
    });

    const q = query.toLowerCase().trim();
    return entries
      .filter((entry) => {
        if (!q) return true;
        return entry.keywords.toLowerCase().includes(q);
      })
      .map((entry) => ({
        type: 'page' as const,
        id: entry.id,
        title: entry.label,
        subtitle: `Module · ${entry.groupTitle}`,
        icon: entry.icon,
        action: () => {
          saveRecentSearch(entry.label);
          onNavigate(entry.tab, entry.subAction);
          onClose();
        },
      }));
  }, [query, activeFilter, user, rolePermissions, onNavigate, onClose]);

  // 2. Products (merges passed products + bounded lazy page when app-level catalog is not eagerly loaded)
  const mergedProducts = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => {
      if (p?.id) map.set(p.id, p);
    });
    lazyProducts.forEach((p) => {
      if (p?.id && !map.has(p.id)) map.set(p.id, p);
    });
    return Array.from(map.values());
  }, [products, lazyProducts]);

  const productResults = useMemo(() => {
    if (activeFilter !== 'all' && activeFilter !== 'products') return [];
    if (!query.trim() && query.length === 0 && activeFilter === 'all') return mergedProducts.slice(0, 3).map(p => wrapProduct(p));
    return mergedProducts
      .filter(p => Boolean(p) && doesProductMatchQuery(p, query))
      .slice(0, 8)
      .map(p => wrapProduct(p));

    function wrapProduct(p: Product) {
      const priceLabel = formatPriceRange(getProductSellingPriceRange(p));
      return {
        type: 'product' as const,
        id: p.id,
        title: p.name,
        subtitle: `SKU: ${p.sku} · Stock: ${p.totalStock ?? 0} · ${priceLabel}`,
        image: p.images?.[0] || p.imageUrls?.[0],
        icon: Package,
        action: () => {
          saveRecentSearch(p.name);
          onNavigate('products', 'detail', p.id);
          onClose();
        }
      };
    }
  }, [query, activeFilter, mergedProducts, onNavigate, onClose]);

  // 3. Orders
  const orderResults = useMemo(() => {
    if (activeFilter !== 'all' && activeFilter !== 'orders') return [];
    if (!query.trim()) return [];
    const q = query.toLowerCase().trim();
    return orders
      .filter(o => {
        if (!o) return false;
        return (
          o.id.toLowerCase().includes(q) ||
          (o.invoiceId && o.invoiceId.toLowerCase().includes(q)) ||
          (o.customerName && o.customerName.toLowerCase().includes(q)) ||
          (o.customerPhone && o.customerPhone.includes(q)) ||
          (o.status && o.status.toLowerCase().includes(q))
        );
      })
      .slice(0, 6)
      .map(o => ({
        type: 'order' as const,
        id: o.id,
        title: `Order #${o.id.substring(0, 8)} (${o.customerName || 'Walk-in'})`,
        subtitle: `Total: ৳${(o.totalAmount || 0).toLocaleString()} · Status: ${o.status || 'Pending'}`,
        icon: ShoppingBag,
        action: () => {
          saveRecentSearch(o.id);
          onNavigate('orders', 'detail', o.id);
          onClose();
        }
      }));
  }, [query, activeFilter, orders, onNavigate, onClose]);

  // 3b. Pre-Orders
  const preOrderResults = useMemo(() => {
    if (!canViewPreOrders) return [];
    if (activeFilter !== 'all' && activeFilter !== 'preorders') return [];
    if (!query.trim() && activeFilter !== 'preorders') return [];
    const q = query.toLowerCase().trim();
    const list = !q
      ? preOrders.slice(0, 8)
      : preOrders
          .filter((po) => {
            if (!po) return false;
            const orderItems = normalizePreOrderItems(po);
            const itemMatch = orderItems.some(
              (it) =>
                it.productName?.toLowerCase().includes(q) ||
                it.sku?.toLowerCase().includes(q) ||
                it.model?.toLowerCase().includes(q) ||
                it.variant?.toLowerCase().includes(q) ||
                it.color?.toLowerCase().includes(q) ||
                it.category?.toLowerCase().includes(q)
            );
            const keywordMatch = po.searchKeywords?.some((kw) => kw.toLowerCase().includes(q));
            return (
              po.preOrderNumber?.toLowerCase().includes(q) ||
              po.customerName?.toLowerCase().includes(q) ||
              po.customerPhone?.includes(q) ||
              po.productName?.toLowerCase().includes(q) ||
              po.sku?.toLowerCase().includes(q) ||
              itemMatch ||
              keywordMatch ||
              po.trackingNumber?.toLowerCase().includes(q) ||
              (canViewSupplier && po.supplierOrderRef?.toLowerCase().includes(q)) ||
              (canViewSupplier && po.supplierName?.toLowerCase().includes(q))
            );
          })
          .slice(0, 8);

    return list.map((po) => ({
      type: 'preorder' as const,
      id: po.id,
      title: `${po.preOrderNumber} · ${formatPreOrderProductLabel(po)} (${formatBrandBadgeMeta(po.subBrand).shortLabel})`,
      subtitle: `${po.customerName} (${po.customerPhone}) · ${po.status} · Total ${formatBDT(po.totalAmount)}${po.trackingNumber ? ` · Trk: ${po.trackingNumber}` : ''}`,
      icon: Plane,
      action: () => {
        saveRecentSearch(po.preOrderNumber);
        onNavigate('preorder_list', 'detail', po.id);
        onClose();
      },
    }));
  }, [canViewPreOrders, canViewSupplier, query, activeFilter, preOrders, onNavigate, onClose]);

  // 4. Invoices
  const invoiceResults = useMemo(() => {
    if (activeFilter !== 'all' && activeFilter !== 'invoices') return [];
    if (!query.trim()) return [];
    const q = query.toLowerCase().trim();
    return invoices
      .filter(inv => {
        if (!inv) return false;
        return (
          (inv.invoiceNumber && inv.invoiceNumber.toLowerCase().includes(q)) ||
          inv.id.toLowerCase().includes(q) ||
          (inv.customerName && inv.customerName.toLowerCase().includes(q)) ||
          (inv.customerPhone && inv.customerPhone.includes(q))
        );
      })
      .slice(0, 6)
      .map(inv => ({
        type: 'invoice' as const,
        id: inv.id,
        title: `Invoice ${inv.invoiceNumber || inv.id}`,
        subtitle: `Customer: ${inv.customerName || 'Walk-in'} · Amount: ৳${(inv.totalAmount || 0).toLocaleString()}`,
        icon: Receipt,
        action: () => {
          saveRecentSearch(inv.invoiceNumber || inv.id);
          onNavigate('invoices', 'detail', inv.id);
          onClose();
        }
      }));
  }, [query, activeFilter, invoices, onNavigate, onClose]);

  // 5. People (Customers, Suppliers, Staff)
  const peopleResults = useMemo(() => {
    if (activeFilter !== 'all' && activeFilter !== 'people') return [];
    if (!query.trim()) return [];
    const q = query.toLowerCase().trim();
    const results: any[] = [];

    // Customers
    customers.forEach(c => {
      if (c.name?.toLowerCase().includes(q) || c.phone?.includes(q) || c.id?.toLowerCase().includes(q)) {
        results.push({
          type: 'customer' as const,
          id: c.id,
          title: c.name,
          subtitle: `Customer · Phone: ${c.phone || 'N/A'}`,
          icon: Contact,
          action: () => {
            saveRecentSearch(c.name);
            onNavigate('customers', 'detail', c.id);
            onClose();
          }
        });
      }
    });

    // Suppliers
    suppliers.forEach(s => {
      if (s.name?.toLowerCase().includes(q) || s.phone?.includes(q)) {
        results.push({
          type: 'supplier' as const,
          id: s.id,
          title: s.name,
          subtitle: `Supplier · Phone: ${s.phone || 'N/A'}`,
          icon: Truck,
          action: () => {
            saveRecentSearch(s.name);
            onNavigate('suppliers', 'detail', s.id);
            onClose();
          }
        });
      }
    });

    // Staff (if privileged)
    if (isPrivileged) {
      staffUsers.forEach(u => {
        if (u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q) || u.phone?.includes(q)) {
          results.push({
            type: 'staff' as const,
            id: u.id,
            title: u.name,
            subtitle: `Staff Member · Role: ${u.role || 'Staff'} · Email: ${u.email}`,
            icon: Users,
            action: () => {
              saveRecentSearch(u.name);
              onNavigate('users');
              onClose();
            }
          });
        }
      });
    }

    return results.slice(0, 8);
  }, [query, activeFilter, customers, suppliers, staffUsers, isPrivileged, onNavigate, onClose]);

  // 6. Categories & Brands
  const catBrandResults = useMemo(() => {
    if (activeFilter !== 'all' && activeFilter !== 'products') return [];
    if (!query.trim()) return [];
    const q = query.toLowerCase().trim();
    const results: any[] = [];

    categories.forEach(c => {
      if (c.name?.toLowerCase().includes(q)) {
        results.push({
          type: 'category' as const,
          id: c.id,
          title: `Category: ${c.name}`,
          subtitle: `Product Category`,
          icon: Layers,
          action: () => {
            onNavigate('products');
            onClose();
          }
        });
      }
    });

    brands.forEach(b => {
      if (b.name?.toLowerCase().includes(q)) {
        results.push({
          type: 'brand' as const,
          id: b.id,
          title: `Brand: ${b.name}`,
          subtitle: `Product Brand`,
          icon: Tag,
          action: () => {
            onNavigate('products');
            onClose();
          }
        });
      }
    });

    return results.slice(0, 5);
  }, [query, activeFilter, categories, brands, onNavigate, onClose]);

  // 7. Quick Actions
  const actionResults = useMemo(() => {
    if (activeFilter !== 'all' && activeFilter !== 'actions') return [];
    const actions = [
      {
        title: 'Add New Product',
        subtitle: 'Quick Action · Open Product Creation Wizard',
        icon: PlusCircle,
        action: () => {
          onNavigate('products', 'add');
          onClose();
        }
      },
      {
        title: 'Stock In / Receive Goods',
        subtitle: 'Quick Action · Inventory Stock Operation',
        icon: ArrowUpDown,
        action: () => {
          onNavigate('stock', 'in');
          onClose();
        }
      },
      {
        title: 'New Sales Order',
        subtitle: 'Quick Action · Order Desk',
        icon: ShoppingBag,
        action: () => {
          onNavigate('orders', 'new');
          onClose();
        }
      },
      ...(onToggleTheme ? [{
        title: 'Toggle Light / Dark Theme',
        subtitle: 'Quick Action · Switch UI Appearance',
        icon: Sun,
        action: () => {
          onToggleTheme();
          onClose();
        }
      }] : []),
      ...(onLogout ? [{
        title: 'Sign Out of Platform',
        subtitle: 'Quick Action · End Session',
        icon: LogOut,
        action: () => {
          onLogout();
          onClose();
        }
      }] : [])
    ];

    if (!query.trim()) return actions.slice(0, 4);
    const q = query.toLowerCase().trim();
    return actions.filter(a => a.title.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q));
  }, [query, activeFilter, isSuperAdmin, onNavigate, onClose, onToggleTheme, onLogout]);

  // Combine all items into a flat list for keyboard navigation
  const allFlattenedResults = useMemo(() => {
    return [
      ...pageResults,
      ...preOrderResults,
      ...productResults,
      ...orderResults,
      ...invoiceResults,
      ...peopleResults,
      ...catBrandResults,
      ...actionResults
    ];
  }, [pageResults, preOrderResults, productResults, orderResults, invoiceResults, peopleResults, catBrandResults, actionResults]);

  // Keyboard navigation handler inside modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(prev => (prev < allFlattenedResults.length - 1 ? prev + 1 : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(prev => (prev > 0 ? prev - 1 : allFlattenedResults.length - 1));
      } else if (e.key === 'Enter' && allFlattenedResults.length > 0) {
        e.preventDefault();
        if (allFlattenedResults[selectedIndex]) {
          allFlattenedResults[selectedIndex].action();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, allFlattenedResults, selectedIndex, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  return (
    <SafeModalPortal isOpen={isOpen} onClose={onClose} fallbackTitle="সার্চ প্যানেল দেখানো যায়নি">
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[1050] flex items-start justify-center pt-16 sm:pt-20 px-4 bg-[var(--color-overlay)] backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl sm-glass-card rounded-3xl border border-[var(--color-border-primary)] shadow-2xl overflow-hidden sm-modal-enter flex flex-col max-h-[75vh]"
        onClick={e => e.stopPropagation()}
      >
        {/* Search Header Input Bar */}
        <div className="p-4 border-b border-[var(--color-border-subtle)] flex items-center gap-3 shrink-0">
          <Search size={22} className="text-[var(--color-gold-accent)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Search anything… (Products, SKU, Orders, Invoices, Customers, Pages, Actions)"
            className="w-full bg-transparent text-sm lg:text-base font-semibold text-[var(--color-text-primary)] placeholder-[var(--color-placeholder)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-1.5 rounded-lg hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer transition-colors"
            >
              <X size={18} />
            </button>
          )}
          <kbd className="px-2.5 py-1 text-xs font-mono font-bold rounded-lg bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] border border-[var(--color-border-primary)]">
            ESC
          </kbd>
        </div>

        {cloudError ? (
          <div className="px-4 py-2 bg-[var(--color-danger-bg)] border-b border-[var(--color-danger-border)] flex items-center justify-between gap-2 text-[11px] text-[var(--color-danger-text)] font-medium">
            <span>{cloudError}</span>
            <button
              type="button"
              onClick={() => void loadCloudSearchEntity(cloudEntity, true)}
              disabled={loading}
              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer disabled:opacity-60"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="px-4 py-2 bg-[var(--color-gold-accent)]/10 border-b border-[var(--color-gold-accent)]/25 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-[var(--color-gold-accent)] font-medium">
              Instant local search active. Load one cloud type only when needed.
            </span>
            <div className="flex items-center gap-1.5">
              <select
                value={cloudEntity}
                onChange={(e) => setCloudEntity(e.target.value as any)}
                aria-label="Entity type to load from cloud"
                className="px-2 py-1 rounded-lg bg-[var(--color-input-bg)] border border-[var(--color-gold-accent)]/40 text-[var(--color-input-text)] text-[11px] font-semibold"
              >
                <option value="orders">Orders</option>
                {canViewPreOrders && <option value="preorders">Pre-Orders</option>}
                <option value="products">Products</option>
                <option value="invoices">Invoices</option>
                <option value="customers">Customers</option>
                <option value="suppliers">Suppliers</option>
              </select>
              <button
                type="button"
                onClick={() => void loadCloudSearchEntity(cloudEntity, Boolean(loadedEntities[cloudEntity]))}
                disabled={loading}
                className="px-2.5 py-1 rounded-lg bg-[var(--color-gold-accent)] hover:bg-[var(--color-gold-hover)] text-[var(--color-gold-text-on-accent)] font-bold cursor-pointer disabled:opacity-60 whitespace-nowrap transition-colors"
              >
                {loading
                  ? 'Loading...'
                  : loadedEntities[cloudEntity]
                    ? `Refresh ${cloudEntity}`
                    : `Load ${cloudEntity}`}
              </button>
            </div>
          </div>
        )}

        {/* Filter Chips Bar */}
        <div className="px-4 py-2 bg-[var(--color-surface-card-hover)]/50 border-b border-[var(--color-border-subtle)] flex items-center gap-2 overflow-x-auto shrink-0 scrollbar-none">
          {[
            { id: 'all', label: 'All Results' },
            { id: 'pages', label: 'Pages' },
            ...(canViewPreOrders ? [{ id: 'preorders', label: 'Pre-Orders' }] : []),
            { id: 'products', label: 'Products' },
            { id: 'orders', label: 'Orders' },
            { id: 'invoices', label: 'Invoices' },
            { id: 'people', label: 'People' },
            { id: 'actions', label: 'Quick Actions' },
          ].map(chip => (
            <button
              key={chip.id}
              type="button"
              onClick={() => {
                setActiveFilter(chip.id as FilterCategory);
                setSelectedIndex(0);
              }}
              className={`px-3 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                activeFilter === chip.id
                  ? 'bg-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)] shadow-xs'
                  : 'bg-[var(--color-surface-card)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] hover:text-[var(--color-text-primary)] border border-[var(--color-border-primary)]'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>

        {/* Results Container */}
        <div ref={resultsContainerRef} className="flex-1 overflow-y-auto p-3 space-y-5 custom-scrollbar min-h-[300px]">
          {loading && (
            <div className="py-12 text-center text-xs font-mono text-[var(--color-text-muted)] flex items-center justify-center gap-2">
              <div className="w-4 h-4 border-2 border-[var(--color-gold-accent)] border-t-transparent rounded-full animate-spin" />
              Loading system index...
            </div>
          )}

          {!loading && allFlattenedResults.length === 0 && (
            <div className="py-16 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-[var(--color-surface-card-hover)] text-[var(--color-text-muted)] flex items-center justify-center mx-auto border border-[var(--color-border-subtle)]">
                <Search size={24} />
              </div>
              <p className="text-sm font-bold text-[var(--color-text-primary)]">No matching results found for "{query}"</p>
              <p className="text-xs text-[var(--color-text-muted)] max-w-xs mx-auto">Try searching by product name, SKU, customer phone number, invoice ID, or module name.</p>
            </div>
          )}

          {!loading && !query.trim() && recentSearches.length > 0 && (
            <div className="px-2">
              <p className="text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest mb-2">Recent Searches</p>
              <div className="flex flex-wrap gap-2">
                {recentSearches.map((term, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setQuery(term)}
                    className="px-3 py-1.5 rounded-xl bg-[var(--color-surface-card-hover)] hover:bg-[var(--color-surface-muted)] text-xs font-medium text-[var(--color-text-primary)] border border-[var(--color-border-subtle)] flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Clock size={12} className="text-[var(--color-text-muted)]" />
                    <span>{term}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Render Groups */}
          {!loading && pageResults.length > 0 && (
            <div className="space-y-1">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest flex items-center justify-between">
                <span>Workspace Pages ({pageResults.length})</span>
              </p>
              {pageResults.map((item) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-[var(--color-surface-card-hover)] group-hover:bg-[var(--color-gold-accent)]/20 text-[var(--color-gold-accent)] transition-colors shrink-0">
                        <Icon size={16} />
                      </div>
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}

          {!loading && preOrderResults.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-[var(--color-border-subtle)]">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                Pre-Orders ({preOrderResults.length})
              </p>
              {preOrderResults.map((item) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-[var(--color-gold-accent)]/12 text-[var(--color-gold-accent)] shrink-0">
                        <Icon size={16} />
                      </div>
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}

          {!loading && productResults.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-[var(--color-border-subtle)]">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                Products ({productResults.length})
              </p>
              {productResults.map((item) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {item.image ? (
                        <img src={imgUrl(item.image, 'thumb')} alt={item.title} loading="lazy" className="w-9 h-9 rounded-xl object-cover border border-[var(--color-border-primary)] shrink-0 bg-[var(--color-surface-muted)]" />
                      ) : (
                        <div className="w-9 h-9 rounded-xl bg-[var(--color-surface-card-hover)] text-[var(--color-gold-accent)] flex items-center justify-center shrink-0">
                          <Package size={16} />
                        </div>
                      )}
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}

          {!loading && orderResults.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-[var(--color-border-subtle)]">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                Orders ({orderResults.length})
              </p>
              {orderResults.map((item) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-[var(--color-surface-card-hover)] text-[var(--color-success-text)] shrink-0">
                        <Icon size={16} />
                      </div>
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}

          {!loading && invoiceResults.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-[var(--color-border-subtle)]">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                Invoices ({invoiceResults.length})
              </p>
              {invoiceResults.map((item) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-[var(--color-surface-card-hover)] text-[var(--color-info-text)] shrink-0">
                        <Icon size={16} />
                      </div>
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}

          {!loading && peopleResults.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-[var(--color-border-subtle)]">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                People & CRM ({peopleResults.length})
              </p>
              {peopleResults.map((item, idx) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id || idx}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-[var(--color-surface-card-hover)] text-purple-400 shrink-0">
                        <Icon size={16} />
                      </div>
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}

          {!loading && catBrandResults.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-[var(--color-border-subtle)]">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                Categories & Brands ({catBrandResults.length})
              </p>
              {catBrandResults.map((item, idx) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id || idx}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-[var(--color-surface-card-hover)] text-[var(--color-gold-accent)] shrink-0">
                        <Icon size={16} />
                      </div>
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}

          {!loading && actionResults.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-[var(--color-border-subtle)]">
              <p className="px-3 py-1 text-[11px] font-mono font-bold text-[var(--color-text-muted)] uppercase tracking-widest">
                Quick Actions ({actionResults.length})
              </p>
              {actionResults.map((item, idx) => {
                const globalIdx = allFlattenedResults.indexOf(item);
                const isSelected = globalIdx === selectedIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={item.action}
                    onMouseEnter={() => setSelectedIndex(globalIdx)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors cursor-pointer group ${
                      isSelected ? 'bg-[var(--color-gold-accent)]/18 text-[var(--color-text-primary)] border border-[var(--color-gold-accent)]/40 font-bold' : 'hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-[var(--color-surface-card-hover)] text-[var(--color-success-text)] shrink-0">
                        <Icon size={16} />
                      </div>
                      <div className="min-w-0 text-left">
                        <p className="font-bold truncate text-[var(--color-text-primary)]">{item.title}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)] font-mono truncate">{item.subtitle}</p>
                      </div>
                    </div>
                    <ArrowRight size={14} className="text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2" />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Hints */}
        <div className="px-4 py-2.5 bg-[var(--color-surface-card-hover)]/75 border-t border-[var(--color-border-subtle)] flex items-center justify-between text-[11px] text-[var(--color-text-muted)] shrink-0 font-mono">
          <span>↑↓ navigate · Enter open · Esc close</span>
          <span className="text-[var(--color-gold-accent)] font-bold">SAT Global Search Engine</span>
        </div>
      </div>
    </div>
    </SafeModalPortal>
  );
};
