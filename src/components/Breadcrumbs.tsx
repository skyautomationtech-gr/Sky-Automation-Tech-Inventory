import React from 'react';
import {
  ChevronRight,
  Home,
  LayoutDashboard,
  Package,
  PackagePlus,
  PlusCircle,
  ClipboardList,
  Wallet,
  Plane,
  Link2,
  Building2,
  ArrowUpDown,
  ShoppingBag,
  Receipt,
  Coins,
  Truck,
  Contact,
  Users,
  UserCheck,
  ShieldCheck,
  Settings,
  User,
  Landmark,
  BookOpen,
  Settings2,
  MessageSquarePlus,
  Globe,
  Inbox,
} from 'lucide-react';
import { getSettingsNavItemBySlug } from '../utils/companySettingsHelpers';

interface BreadcrumbsProps {
  currentTab: string;
  currentSubAction?: string;
  onNavigate?: (tab: string) => void;
  className?: string;
}

interface TabMeta {
  group: string;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}

export const TAB_DIRECTORY: Record<string, TabMeta> = {
  dashboard: { group: 'Dashboard', label: 'Dashboard', icon: LayoutDashboard },
  products: { group: 'Inventory', label: 'Products & Stock', icon: Package },
  preorder_overview: { group: 'Pre-Order Management', label: 'Overview Dashboard', icon: PackagePlus },
  preorder_create: { group: 'Pre-Order Management', label: 'Create Pre-Order', icon: PlusCircle },
  preorder_list: { group: 'Pre-Order Management', label: 'All Pre-Orders', icon: ClipboardList },
  preorder_payments: { group: 'Pre-Order Management', label: 'Payment Management', icon: Wallet },
  preorder_tracking: { group: 'Pre-Order Management', label: 'Shipment Tracking', icon: Plane },
  preorder_links: { group: 'Pre-Order Management', label: 'Customer Tracking Links', icon: Link2 },
  preorder_suppliers: { group: 'Pre-Order Management', label: 'Supplier Management', icon: Building2 },
  stock: { group: 'Inventory', label: 'Stock Operations', icon: ArrowUpDown },
  orders: { group: 'Sales', label: 'Orders', icon: ShoppingBag },
  viewer_orders: { group: 'Sales', label: 'Viewer Orders', icon: ClipboardList },
  website_orders: { group: 'Sales', label: 'Website Orders', icon: Inbox },
  website_settings: { group: 'Sales', label: 'Website', icon: Globe },
  invoices: { group: 'Sales', label: 'Invoices', icon: Receipt },
  receivables: { group: 'Sales', label: 'Due Payments', icon: Coins },
  suppliers: { group: 'People & CRM', label: 'Supplier Directory', icon: Truck },
  customers: { group: 'People & CRM', label: 'Customer Directory', icon: Contact },
  users: { group: 'People & CRM', label: 'User Management', icon: ShieldCheck },
  hr: { group: 'People & CRM', label: 'HR Management', icon: Users },
  feature_requests: { group: 'People & CRM', label: 'Requests', icon: MessageSquarePlus },
  fin_accounts: { group: 'Finance', label: 'Accounts', icon: Landmark },
  fin_transactions: { group: 'Finance', label: 'Transactions', icon: BookOpen },
  fin_income_expense: { group: 'Finance', label: 'Income & Expense', icon: Receipt },
  fin_sales: { group: 'Finance', label: 'Sales & Collection', icon: ShoppingBag },
  fin_courier: { group: 'Finance', label: 'Courier Settlement', icon: Truck },
  fin_customer_due: { group: 'Finance', label: 'Customer Due', icon: UserCheck },
  fin_settings: { group: 'Finance', label: 'Couriers & Settings', icon: Settings2 },
  finance: { group: 'Finance', label: 'Finance', icon: Landmark },
  settings: { group: 'Company Settings', label: 'Parent Company (HQ)', icon: Settings },
  profile: { group: 'Administration', label: 'Profile Settings', icon: User },
};

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({ currentTab, currentSubAction, onNavigate, className = '' }) => {
  const meta =
    currentTab === 'settings'
      ? {
          group: 'Company Settings',
          label: getSettingsNavItemBySlug(currentSubAction).label,
          icon: Settings,
        }
      : TAB_DIRECTORY[currentTab] || {
          group: 'Platform',
          label: currentTab.replace(/_/g, ' '),
          icon: LayoutDashboard,
        };

  const CurrentIcon = meta.icon;

  return (
    <nav
      aria-label="Breadcrumb"
      className={`flex items-center gap-1.5 text-xs text-[var(--color-text-muted)] font-medium ${className}`}
    >
      <button
        type="button"
        onClick={() => onNavigate && onNavigate('dashboard')}
        className="flex items-center gap-1.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition-colors cursor-pointer group"
        title="Go to Dashboard"
      >
        <Home size={13} className="text-[var(--color-text-muted)] group-hover:text-[var(--color-gold-accent)] transition-colors" />
        <span className="hidden sm:inline">Home</span>
      </button>

      <ChevronRight size={13} className="text-[var(--color-border-primary)] shrink-0" />

      <span className="text-[var(--color-text-muted)] truncate max-w-[140px] sm:max-w-none">
        {meta.group}
      </span>

      <ChevronRight size={13} className="text-[var(--color-border-primary)] shrink-0" />

      <div className="flex items-center gap-1.5 font-bold text-[var(--color-text-primary)]">
        <CurrentIcon size={13} className="text-[var(--color-gold-accent)] shrink-0" />
        <span className="truncate max-w-[180px] sm:max-w-none">{meta.label}</span>
      </div>
    </nav>
  );
};
