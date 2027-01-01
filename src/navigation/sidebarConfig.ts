import React from 'react';
import {
  LayoutDashboard,
  Package,
  PackagePlus,
  ShoppingBag,
  Users,
  Settings,
  Landmark,
  Building2,
  Tag,
  Receipt,
  Sliders,
  Link2,
  Eye,
  Download,
  Globe,
  SlidersHorizontal,
  MessageSquarePlus,
  Inbox,
} from 'lucide-react';
import { RolePermissionsMap, UserProfile } from '../types';
import { PRE_ORDER_NAV_ITEMS, hasPermission } from '../preOrders/constants';
import { normalizeSettingsRouteSlug } from '../utils/companySettingsHelpers';

export interface SidebarBadgeCounts {
  outOfStockCount?: number;
  archiveCount?: number;
  pendingProductsCount?: number;
  deletionRequestsCount?: number;
  pendingPreOrderVerificationsCount?: number;
  pendingUsersCount?: number;
  newWebOrdersCount?: number;
}

export interface SidebarSubItem {
  id: string;
  label: string;
  tab: string;
  subAction?: string;
  icon?: React.ComponentType<{ size?: number; className?: string }>;
  badgeCount?: number;
  badgeTone?: 'danger' | 'amber' | 'neutral';
  keywords?: string;
}

export interface SidebarGroup {
  id: string;
  title: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  /** Single top-level route without expandable children (e.g. Dashboard) */
  singleTab?: string;
  badgeText?: string;
  badgeTone?: 'green';
  items: SidebarSubItem[];
}

export function normalizeDefaultSubAction(tab: string, subAction?: string): string | undefined {
  if (tab === 'products') {
    if (
      subAction === 'catalog' ||
      subAction === 'categories' ||
      subAction === 'brands' ||
      subAction === 'attributes' ||
      subAction === 'out_of_stock' ||
      subAction === 'pending' ||
      subAction === 'archive' ||
      subAction === 'deletion_requests'
    ) {
      return subAction;
    }
    return 'catalog';
  }
  if (tab === 'stock') {
    if (subAction === 'in' || subAction === 'out' || subAction === 'adjust') {
      return subAction;
    }
    return 'in';
  }
  if (tab === 'orders') {
    if (subAction === 'create' || subAction === 'new') return 'create';
    return 'list';
  }
  if (tab === 'users') {
    if (subAction === 'pending' || subAction === 'permissions' || subAction === 'registry') {
      return subAction;
    }
    return 'registry';
  }
  if (tab === 'settings') {
    return normalizeSettingsRouteSlug(subAction);
  }
  return subAction;
}

export function buildSidebarGroups({
  user,
  rolePermissions = null,
  badges = {},
}: {
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  badges?: SidebarBadgeCounts;
}): SidebarGroup[] {
  const isStaff = user?.role === 'staff';
  const isSuperAdmin = user?.role === 'superadmin' || (user?.role as string) === 'super_admin';
  const isPrivileged = isSuperAdmin || user?.role === 'admin';
  const canViewPreOrders = hasPermission(user, rolePermissions, 'preOrderView');
  const canViewFinance = isSuperAdmin && hasPermission(user, rolePermissions, 'finView');
  const canViewHr = hasPermission(user, rolePermissions, 'hrView');

  const visiblePreOrderSubItems = canViewPreOrders
    ? PRE_ORDER_NAV_ITEMS.filter((item) =>
        hasPermission(user, rolePermissions, item.requiredPermission)
      )
    : [];

  const groups: SidebarGroup[] = [
    {
      id: 'dashboard',
      title: 'Dashboard',
      icon: LayoutDashboard,
      singleTab: 'dashboard',
      items: [],
    },
    {
      id: 'inventory',
      title: 'Inventory',
      icon: Package,
      items: [
        {
          id: 'inventory_catalog',
          label: 'Products & Stock',
          tab: 'products',
          subAction: 'catalog',
          keywords: 'products catalog sku items stock',
        },
        {
          id: 'inventory_categories',
          label: 'Categories',
          tab: 'products',
          subAction: 'categories',
          keywords: 'categories crud taxonomy',
        },
        {
          id: 'inventory_brands',
          label: 'Brands',
          tab: 'products',
          subAction: 'brands',
          keywords: 'brands logos crud',
        },
        ...(!isStaff
          ? [
              {
                id: 'inventory_attributes',
                label: 'Attributes',
                tab: 'products',
                subAction: 'attributes',
                keywords: 'colors models attributes variants',
              },
            ]
          : []),
        {
          id: 'inventory_stock_in',
          label: 'Stock In',
          tab: 'stock',
          subAction: 'in',
          keywords: 'stock in receive purchase inventory',
        },
        {
          id: 'inventory_stock_out',
          label: 'Stock Out',
          tab: 'stock',
          subAction: 'out',
          keywords: 'stock out dispatch damage',
        },
        {
          id: 'inventory_stock_adjust',
          label: 'Stock Adjustment',
          tab: 'stock',
          subAction: 'adjust',
          keywords: 'stock adjustment audit reconciliation',
        },
        {
          id: 'inventory_out_of_stock',
          label: 'Out of Stock',
          tab: 'products',
          subAction: 'out_of_stock',
          badgeCount: badges.outOfStockCount,
          badgeTone: 'danger',
          keywords: 'out of stock empty zero reorder',
        },
        ...(isSuperAdmin
          ? [
              {
                id: 'inventory_archive',
                label: 'Archive',
                tab: 'products',
                subAction: 'archive',
                badgeCount: badges.archiveCount,
                badgeTone: 'neutral' as const,
                keywords: 'archived products hidden',
              },
              {
                id: 'inventory_pending',
                label: 'Pending Approvals',
                tab: 'products',
                subAction: 'pending',
                badgeCount: badges.pendingProductsCount,
                badgeTone: 'danger' as const,
                keywords: 'pending products review approval',
              },
              {
                id: 'inventory_deletion_requests',
                label: 'Deletion Requests',
                tab: 'products',
                subAction: 'deletion_requests',
                badgeCount: badges.deletionRequestsCount,
                badgeTone: 'danger' as const,
                keywords: 'deletion requests remove products',
              },
            ]
          : []),
      ],
    },
    ...(visiblePreOrderSubItems.length > 0
      ? [
          {
            id: 'preorder',
            title: 'Pre-Order Management',
            icon: PackagePlus,
            badgeText: 'New',
            badgeTone: 'green' as const,
            items: visiblePreOrderSubItems.map((sub) => ({
              id: sub.id,
              label: sub.label,
              tab: sub.id,
              badgeCount:
                sub.id === 'preorder_payments'
                  ? badges.pendingPreOrderVerificationsCount
                  : undefined,
              badgeTone: 'amber' as const,
              keywords: `pre-order preorder ${sub.label}`,
            })),
          },
        ]
      : []),
    {
      id: 'sales',
      title: 'Sales',
      icon: ShoppingBag,
      items: [
        {
          id: 'sales_order_desk',
          label: 'Order Desk',
          tab: 'orders',
          subAction: 'create',
          keywords: 'order desk create new sales order',
        },
        {
          id: 'sales_orders',
          label: 'Orders',
          tab: 'orders',
          subAction: 'list',
          keywords: 'orders list courier fulfillment',
        },
        {
          id: 'sales_invoices',
          label: 'Invoices',
          tab: 'invoices',
          keywords: 'invoices billing pdf receipts',
        },
        {
          id: 'sales_receivables',
          label: 'Due Payments',
          tab: 'receivables',
          keywords: 'due payments receivables collection',
        },
        ...(isPrivileged
          ? [
              {
                id: 'sales_viewer_orders',
                label: 'Viewer Orders',
                tab: 'viewer_orders',
                keywords: 'viewer mobile sales staff orders inbox confirm reject',
              },
              {
                id: 'sales_website_orders',
                label: 'Website Orders',
                tab: 'website_orders',
                icon: Inbox,
                badgeCount: badges.newWebOrdersCount,
                badgeTone: 'amber' as const,
                keywords: 'website orders gadgetzu web inbox confirm payment verify',
              },
              {
                id: 'sales_website_settings',
                label: 'Website',
                tab: 'website_settings',
                icon: Globe,
                keywords: 'website gadgetzu storefront settings payment delivery catalog visibility',
              },
            ]
          : []),
      ],
    },
    ...(canViewFinance
      ? [
          {
            id: 'finance',
            title: 'Finance',
            icon: Landmark,
            items: [
              {
                id: 'fin_accounts',
                label: 'Accounts',
                tab: 'fin_accounts',
                keywords: 'finance accounts bank cash bkash nagad rocket redotpay sweep',
              },
              {
                id: 'fin_transactions',
                label: 'Transactions',
                tab: 'fin_transactions',
                keywords: 'finance transactions ledger double entry reversal',
              },
              {
                id: 'fin_income_expense',
                label: 'Income & Expense',
                tab: 'fin_income_expense',
                keywords: 'finance income expense loss transfer receipt',
              },
              {
                id: 'fin_sales',
                label: 'Sales & Collection',
                tab: 'fin_sales',
                keywords: 'finance sales collection backfill cogs gross profit',
              },
              {
                id: 'fin_courier',
                label: 'Courier Settlement',
                tab: 'fin_courier',
                keywords: 'finance courier settlement carrybee steadfast paperfly cod dispute',
              },
              {
                id: 'fin_customer_due',
                label: 'Customer Due',
                tab: 'fin_customer_due',
                keywords: 'finance customer due aging advances cod in transit',
              },
              {
                id: 'fin_settings',
                label: 'Couriers & Settings',
                tab: 'fin_settings',
                keywords: 'finance couriers settings digits auto posting threshold',
              },
            ],
          },
        ]
      : []),
    {
      id: 'crm',
      title: 'People & CRM',
      icon: Users,
      items: [
        {
          id: 'crm_customers',
          label: 'Customer Directory',
          tab: 'customers',
          keywords: 'customers crm buyers directory',
        },
        {
          id: 'crm_suppliers',
          label: 'Supplier Directory',
          tab: 'suppliers',
          keywords: 'suppliers vendors procurement',
        },
        ...(canViewHr
          ? [
              {
                id: 'crm_hr',
                label: 'HR Management',
                tab: 'hr',
                keywords: 'hr staff employees contracts profiles joining tenure',
              },
            ]
          : []),
        ...(isSuperAdmin
          ? [
              {
                id: 'crm_permissions',
                label: 'Staff Permissions',
                tab: 'users',
                subAction: 'permissions',
                keywords: 'role permissions matrix pre-order access',
              },
            ]
          : []),
        ...(isPrivileged
          ? [
              {
                id: 'crm_users',
                label: 'User Management',
                tab: 'users',
                subAction: 'registry',
                keywords: 'users staff registry accounts',
              },
            ]
          : []),
        ...(isPrivileged
          ? [
              {
                id: 'crm_feature_requests',
                label: 'Requests',
                tab: 'feature_requests',
                icon: MessageSquarePlus,
                keywords: 'requests feature bug suggestion feedback staff মতামত অনুরোধ',
              },
            ]
          : []),
        ...(isSuperAdmin
          ? [
              {
                id: 'crm_pending_users',
                label: 'Sign-up Approvals',
                tab: 'users',
                subAction: 'pending',
                badgeCount: badges.pendingUsersCount,
                badgeTone: 'amber' as const,
                keywords: 'pending users signup approvals registration',
              },
            ]
          : []),
      ],
    },
    ...(isSuperAdmin
      ? [
          {
            id: 'company_settings',
            title: 'Company Settings',
            icon: SlidersHorizontal,
            items: [
              {
                id: 'settings_parent',
                label: 'Parent Company (HQ)',
                tab: 'settings',
                subAction: 'parent',
                icon: Building2,
                keywords: 'company settings parent hq logo address phone email',
              },
              {
                id: 'settings_brands',
                label: 'Selling Sub-Brands',
                tab: 'settings',
                subAction: 'brands',
                icon: Tag,
                keywords: 'company settings selling sub brands registry accent prefix',
              },
              {
                id: 'settings_invoice',
                label: 'Invoice & Payment',
                tab: 'settings',
                subAction: 'invoice',
                icon: Receipt,
                keywords: 'company settings invoice payment bkash nagad bank prefixes terms',
              },
              {
                id: 'settings_inventory',
                label: 'Inventory Thresholds',
                tab: 'settings',
                subAction: 'inventory',
                icon: Sliders,
                keywords: 'company settings inventory thresholds low stock aging supplier',
              },
              {
                id: 'settings_tracking',
                label: 'Public Tracking Portal',
                tab: 'settings',
                subAction: 'tracking',
                icon: Link2,
                keywords: 'company settings public tracking portal url expiry template',
              },
              {
                id: 'settings_preview',
                label: 'Live Invoice Preview',
                tab: 'settings',
                subAction: 'preview',
                icon: Eye,
                keywords: 'company settings live invoice preview template',
              },
              {
                id: 'settings_backup',
                label: 'Data Backup & Export',
                tab: 'settings',
                subAction: 'backup',
                icon: Download,
                keywords: 'company settings data backup export excel csv maintenance epoch',
              },
              {
                id: 'settings_regional',
                label: 'General & Regional',
                tab: 'settings',
                subAction: 'regional',
                icon: Globe,
                keywords: 'company settings general regional language digits date currency week',
              },
            ],
          },
        ]
      : []),
    {
      id: 'administration',
      title: 'Administration',
      icon: Settings,
      items: [
        {
          id: 'admin_profile_settings',
          label: 'Profile Settings',
          tab: 'profile',
          keywords: 'profile account password security notifications',
        },
      ],
    },
  ];

  return groups.filter((group) => Boolean(group.singleTab) || group.items.length > 0);
}

export function isSidebarSubItemActive(
  item: SidebarSubItem,
  currentTab: string,
  currentSubAction?: string
): boolean {
  if (item.tab !== currentTab) return false;
  if (!item.subAction) return true;
  const normalized = normalizeDefaultSubAction(currentTab, currentSubAction);
  return normalized === item.subAction;
}

export function findActiveNavigationMatch(
  groups: SidebarGroup[],
  currentTab: string,
  currentSubAction?: string
): { group: SidebarGroup; subItem?: SidebarSubItem } | null {
  for (const group of groups) {
    if (
      group.singleTab &&
      (group.singleTab === currentTab ||
        (group.singleTab === 'finance' && currentTab.startsWith('fin_')))
    ) {
      return { group };
    }
    for (const subItem of group.items) {
      if (isSidebarSubItemActive(subItem, currentTab, currentSubAction)) {
        return { group, subItem };
      }
    }
    if (group.id === 'finance' && currentTab === 'finance' && group.items.length > 0) {
      return { group, subItem: group.items[0] };
    }
    if (group.id === 'company_settings' && currentTab === 'settings' && group.items.length > 0) {
      return { group, subItem: group.items[0] };
    }
  }
  return null;
}
