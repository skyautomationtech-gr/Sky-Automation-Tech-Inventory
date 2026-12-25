import type { ComponentType, LazyExoticComponent } from 'react';
import {
  Landmark,
  BookOpen,
  ReceiptText,
  ShoppingBag,
  Truck,
  UserCheck,
  ClipboardCheck,
  ShieldCheck,
  Settings2,
} from 'lucide-react';
import type { CompanySettings, Product, SubBrand, UserProfile } from '../types';
import { lazyWithRetry } from '../utils/lazyWithRetry';

export type FinanceTabId =
  | 'fin_accounts'
  | 'fin_transactions'
  | 'fin_income_expense'
  | 'fin_sales'
  | 'fin_courier'
  | 'fin_customer_due'
  | 'fin_opening'
  | 'fin_opening_setup'
  | 'fin_settings';

export interface FinanceTabCommonProps {
  user: UserProfile;
  products?: Product[];
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  onNavigate: (tab: FinanceTabId) => void;
  onOpenOrder?: (orderId: string) => void;
}

export interface FinanceTabDefinition {
  id: FinanceTabId;
  slug: string;
  label: string;
  route: string;
  order: number;
  icon: ComponentType<{ size?: number; className?: string }>;
  keywords: string;
  component: LazyExoticComponent<ComponentType<FinanceTabCommonProps>>;
}

const FinanceAccountsView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceAccountsView'),
  'src/components/Finance/FinanceAccountsView.tsx',
  { label: 'Finance Accounts' }
);

const FinanceTransactionsView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceTransactionsView'),
  'src/components/Finance/FinanceTransactionsView.tsx',
  { label: 'Finance Transactions' }
);

const FinanceIncomeExpenseView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceIncomeExpenseView'),
  'src/components/Finance/FinanceIncomeExpenseView.tsx',
  { label: 'Finance Income & Expense' }
);

const FinanceSalesCollectionView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceSalesCollectionView'),
  'src/components/Finance/FinanceSalesCollectionView.tsx',
  { label: 'Finance Sales & Collection' }
);

const FinanceCourierSettlementView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceCourierSettlementView'),
  'src/components/Finance/FinanceCourierSettlementView.tsx',
  { label: 'Finance Courier Settlement' }
);

const FinanceCustomerDueView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceCustomerDueView'),
  'src/components/Finance/FinanceCustomerDueView.tsx',
  { label: 'Finance Customer Due' }
);

const FinanceOpeningWizard = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceOpeningWizard'),
  'src/components/Finance/FinanceOpeningWizard.tsx',
  { label: 'Finance Opening Balances' }
);

const FinanceOpeningSetupView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceOpeningSetupView'),
  'src/components/Finance/FinanceOpeningSetupView.tsx',
  { label: 'Finance Opening Setup' }
);

const FinanceSettingsView = lazyWithRetry<ComponentType<FinanceTabCommonProps>>(
  () => import('../components/Finance/FinanceSettingsView'),
  'src/components/Finance/FinanceSettingsView.tsx',
  { label: 'Finance Couriers & Settings' }
);

/**
 * Single shared Finance tab registry.
 * Order:
 *  10 Accounts
 *  20 Transactions
 *  30 Income & Expense
 *  40 Sales & Collection
 *  50 Courier Settlement
 *  60 Customer Due
 *  70 (Purchases & Suppliers — future prompt)
 *  80 Opening Balances
 *  90 Couriers & Settings
 */
const RAW_FINANCE_TABS: FinanceTabDefinition[] = [
  {
    id: 'fin_accounts',
    slug: 'accounts',
    label: 'Accounts',
    route: '/finance/accounts',
    order: 10,
    icon: Landmark,
    keywords: 'accounts bank cash bkash nagad rocket redotpay sweep transfer receivables',
    component: FinanceAccountsView,
  },
  {
    id: 'fin_transactions',
    slug: 'transactions',
    label: 'Transactions',
    route: '/finance/transactions',
    order: 20,
    icon: BookOpen,
    keywords: 'transactions ledger journal double entry dr cr reversal',
    component: FinanceTransactionsView,
  },
  {
    id: 'fin_income_expense',
    slug: 'income-expense',
    label: 'Income & Expense',
    route: '/finance/income-expense',
    order: 30,
    icon: ReceiptText,
    keywords: 'income expense loss transfer receipt batch categories',
    component: FinanceIncomeExpenseView,
  },
  {
    id: 'fin_sales',
    slug: 'sales',
    label: 'Sales & Collection',
    route: '/finance/sales',
    order: 40,
    icon: ShoppingBag,
    keywords: 'sales collection backfill orders advances courier fee delivery gross profit',
    component: FinanceSalesCollectionView,
  },
  {
    id: 'fin_courier',
    slug: 'courier-settlement',
    label: 'Courier Settlement',
    route: '/finance/courier-settlement',
    order: 50,
    icon: Truck,
    keywords: 'courier settlement carrybee steadfast paperfly cod remit dispute return',
    component: FinanceCourierSettlementView,
  },
  {
    id: 'fin_customer_due',
    slug: 'customer-due',
    label: 'Customer Due',
    route: '/finance/customer-due',
    order: 60,
    icon: UserCheck,
    keywords: 'customer due aging advances held cod in transit collection',
    component: FinanceCustomerDueView,
  },
  {
    id: 'fin_opening',
    slug: 'opening-balances',
    label: 'Opening Balances',
    route: '/finance/opening-balances',
    order: 80,
    icon: ClipboardCheck,
    keywords: 'opening balances wizard capital pre-opening reconciliation',
    component: FinanceOpeningWizard,
  },
  {
    id: 'fin_opening_setup',
    slug: 'opening-setup',
    label: 'Opening Setup',
    route: '/finance/opening-setup',
    order: 85,
    icon: ShieldCheck,
    keywords: 'opening setup preset city bank 4091.77 historical expenses 2026-03-31 sat',
    component: FinanceOpeningSetupView,
  },
  {
    id: 'fin_settings',
    slug: 'settings',
    label: 'Couriers & Settings',
    route: '/finance/settings',
    order: 90,
    icon: Settings2,
    keywords: 'couriers settings bangla english digits auto posting threshold',
    component: FinanceSettingsView,
  },
];

export const FINANCE_TAB_REGISTRY: readonly FinanceTabDefinition[] =
  [...RAW_FINANCE_TABS].sort((a, b) => a.order - b.order);

export const FINANCE_TAB_MAP: Record<FinanceTabId, FinanceTabDefinition> =
  FINANCE_TAB_REGISTRY.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<FinanceTabId, FinanceTabDefinition>
  );

export const FINANCE_LAST_TAB_STORAGE_KEY = 'sat_fin_last_tab_v1';

export function isFinanceTabId(value: unknown): value is FinanceTabId {
  return typeof value === 'string' && value in FINANCE_TAB_MAP;
}

export function getFinanceTabById(id?: string | null): FinanceTabDefinition {
  if (id && isFinanceTabId(id)) {
    return FINANCE_TAB_MAP[id];
  }
  return FINANCE_TAB_REGISTRY[0];
}

export function getFinanceTabBySlug(slug?: string | null): FinanceTabDefinition | null {
  const clean = String(slug || '')
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '');
  if (!clean) return null;
  return FINANCE_TAB_REGISTRY.find((t) => t.slug === clean || t.id === clean) || null;
}

export function getLastOpenedFinanceTab(): FinanceTabId {
  if (typeof window === 'undefined') return 'fin_accounts';
  try {
    const saved = window.localStorage.getItem(FINANCE_LAST_TAB_STORAGE_KEY);
    if (saved && isFinanceTabId(saved)) {
      return saved;
    }
  } catch {
    // ignore storage failures
  }
  return 'fin_accounts';
}

export function saveLastOpenedFinanceTab(tabId: FinanceTabId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(FINANCE_LAST_TAB_STORAGE_KEY, tabId);
  } catch {
    // ignore storage failures
  }
}

export interface ParsedFinanceRoute {
  isFinanceRoute: boolean;
  tabId: FinanceTabId;
}

export function parseFinanceRouteFromUrl(hrefOrLocation?: {
  pathname?: string;
  search?: string;
  hash?: string;
}): ParsedFinanceRoute | null {
  const loc =
    hrefOrLocation ||
    (typeof window !== 'undefined'
      ? window.location
      : { pathname: '/', search: '', hash: '' });

  const pathname = String(loc.pathname || '').replace(/\/+$/, '');
  const searchParams = new URLSearchParams(loc.search || '');
  const queryTab = (searchParams.get('tab') || '').trim().toLowerCase();
  const querySub = (searchParams.get('fin') || searchParams.get('sub') || '').trim().toLowerCase();

  // Direct legacy or explicit tab param: ?tab=fin_income_expense
  if (isFinanceTabId(queryTab)) {
    return { isFinanceRoute: true, tabId: queryTab };
  }
  if (queryTab === 'finance') {
    const subMatch = getFinanceTabBySlug(querySub);
    return {
      isFinanceRoute: true,
      tabId: subMatch ? subMatch.id : getLastOpenedFinanceTab(),
    };
  }

  // Clean path routes: /finance or /finance/<slug>
  if (pathname === '/finance' || pathname.startsWith('/finance/')) {
    const rest = pathname.slice('/finance'.length).replace(/^\/+/, '');
    const seg = rest.split('/')[0];
    if (!seg) {
      return { isFinanceRoute: true, tabId: getLastOpenedFinanceTab() };
    }
    const matched = getFinanceTabBySlug(seg);
    return {
      isFinanceRoute: true,
      tabId: matched ? matched.id : getLastOpenedFinanceTab(),
    };
  }

  return null;
}

export function syncFinanceBrowserUrl(tabId: FinanceTabId, replace = false): void {
  if (typeof window === 'undefined') return;
  try {
    const def = getFinanceTabById(tabId);
    const url = new URL(window.location.href);
    url.searchParams.delete('tab');
    url.searchParams.delete('page');
    url.searchParams.delete('fin');
    const nextHref = `${def.route}${url.search}`;
    const currentHref = `${window.location.pathname}${window.location.search}`;
    if (currentHref === nextHref) return;
    if (replace) {
      window.history.replaceState({ tab: 'finance', finTab: def.id }, '', nextHref);
    } else {
      window.history.pushState({ tab: 'finance', finTab: def.id }, '', nextHref);
    }
  } catch {
    // ignore history API errors
  }
}

export function clearFinanceBrowserUrlIfActive(nextTab: string): void {
  if (typeof window === 'undefined') return;
  try {
    const pathname = window.location.pathname || '/';
    if (pathname === '/finance' || pathname.startsWith('/finance/')) {
      const url = new URL(window.location.href);
      url.pathname = '/';
      url.searchParams.delete('fin');
      url.searchParams.delete('tab');
      window.history.pushState({ tab: nextTab }, '', `${url.pathname}${url.search}`);
    }
  } catch {
    // ignore history API errors
  }
}
