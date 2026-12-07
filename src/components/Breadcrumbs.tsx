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
  BarChart3,
  Activity,
  Contact,
  Users,
  ShieldCheck,
  Settings,
  User,
  Bell,
  HelpCircle,
  Landmark,
  BookOpen,
  ClipboardCheck,
  Settings2,
} from 'lucide-react';

interface BreadcrumbsProps {
  currentTab: string;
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
  preorder_reminders: { group: 'Pre-Order Management', label: 'Notifications & Reminders', icon: Bell },
  preorder_reports: { group: 'Pre-Order Management', label: 'Reports & History', icon: BarChart3 },
  preorder_help: { group: 'Pre-Order Management', label: 'Help & Guide', icon: HelpCircle },
  stock: { group: 'Inventory', label: 'Master Stock Ledger', icon: ArrowUpDown },
  orders: { group: 'Sales', label: 'Orders', icon: ShoppingBag },
  invoices: { group: 'Sales', label: 'Invoices', icon: Receipt },
  receivables: { group: 'Sales', label: 'Due Payments', icon: Coins },
  suppliers: { group: 'People & CRM', label: 'Supplier Directory', icon: Truck },
  audit_logs: { group: 'Intelligence & Audit', label: 'Audit Logs', icon: Activity },
  customers: { group: 'People & CRM', label: 'Customer Directory', icon: Contact },
  attendance: { group: 'People & CRM', label: 'Attendance Log', icon: Users },
  users: { group: 'People & CRM', label: 'User Management', icon: ShieldCheck },
  fin_accounts: { group: 'Finance', label: 'Accounts', icon: Landmark },
  fin_transactions: { group: 'Finance', label: 'Transactions', icon: BookOpen },
  fin_income_expense: { group: 'Finance', label: 'Income & Expense', icon: Receipt },
  fin_opening: { group: 'Finance', label: 'Opening Balances', icon: ClipboardCheck },
  fin_settings: { group: 'Finance', label: 'Couriers & Settings', icon: Settings2 },
  finance: { group: 'Finance', label: 'Finance', icon: Landmark },
  settings: { group: 'Administration', label: 'Company Settings', icon: Settings },
  profile: { group: 'Administration', label: 'Profile Settings', icon: User },
};

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({ currentTab, onNavigate, className = '' }) => {
  const meta = TAB_DIRECTORY[currentTab] || {
    group: 'Platform',
    label: currentTab.replace(/_/g, ' '),
    icon: LayoutDashboard,
  };

  const CurrentIcon = meta.icon;

  return (
    <nav
      aria-label="Breadcrumb"
      className={`flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-medium ${className}`}
    >
      <button
        type="button"
        onClick={() => onNavigate && onNavigate('dashboard')}
        className="flex items-center gap-1.5 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors cursor-pointer group"
        title="Go to Dashboard"
      >
        <Home size={13} className="text-slate-400 group-hover:text-brand-gold transition-colors" />
        <span className="hidden sm:inline">Home</span>
      </button>

      <ChevronRight size={13} className="text-slate-300 dark:text-slate-600 shrink-0" />

      <span className="text-slate-400 dark:text-slate-500 truncate max-w-[140px] sm:max-w-none">
        {meta.group}
      </span>

      <ChevronRight size={13} className="text-slate-300 dark:text-slate-600 shrink-0" />

      <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
        <CurrentIcon size={13} className="text-brand-gold shrink-0" />
        <span className="truncate max-w-[180px] sm:max-w-none">{meta.label}</span>
      </div>
    </nav>
  );
};
