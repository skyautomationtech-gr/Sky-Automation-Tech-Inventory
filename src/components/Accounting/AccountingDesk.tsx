import React, { useState, useEffect } from 'react';
import {
  BarChart3,
  Briefcase,
  Building,
  AlertTriangle,
  ShoppingBag,
  CreditCard,
  Coins,
  TrendingDown,
} from 'lucide-react';
import { UserProfile, SubBrand, CompanySettings } from '../../types';
import { AccountingOverview } from './AccountingOverview';
import { InvestmentsTab } from './InvestmentsTab';
import { CompanyPurchasesTab } from './CompanyPurchasesTab';
import { CompanyLossesTab } from './CompanyLossesTab';
import { LossMakingOrdersTab } from './LossMakingOrdersTab';
import { PaymentPlatformTab } from './PaymentPlatformTab';
import { OtherReceivablesTab } from './OtherReceivablesTab';
import { ExpensesTab } from './ExpensesTab';
import ErrorBoundary from '../ErrorBoundary';

interface AccountingDeskProps {
  user: UserProfile;
  initialTab?: string;
  onTabChange?: (tab: string) => void;
  subBrands?: SubBrand[];
  companySettings?: CompanySettings | null;
  globalBrandFilter?: string;
}

export const AccountingDesk: React.FC<AccountingDeskProps> = ({
  user,
  initialTab,
  onTabChange,
  subBrands,
  companySettings,
  globalBrandFilter,
}) => {
  const [activeTab, setActiveTab] = useState<string>(initialTab || 'overview');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const handleSelectTab = (tabId: string) => {
    setActiveTab(tabId);
    onTabChange?.(tabId);
  };

  const tabs = [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'investments', label: 'Investments', icon: Briefcase },
    { id: 'purchases', label: 'Purchases', icon: Building },
    { id: 'losses', label: 'Losses', icon: AlertTriangle },
    { id: 'loss_orders', label: 'Loss Orders', icon: ShoppingBag },
    { id: 'platforms', label: 'Gateways', icon: CreditCard },
    { id: 'receivables', label: 'Receivables', icon: Coins },
    { id: 'expenses', label: 'Expenses', icon: TrendingDown },
  ];

  const isOverview = activeTab === 'overview';

  return (
    <div className="space-y-4 w-full max-w-[1920px] mx-auto pb-10">
      {/* Single clean sub-page switcher bar */}
      <nav
        aria-label="Accounting sections"
        className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800 pb-1"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleSelectTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg whitespace-nowrap transition cursor-pointer ${
                isActive
                  ? 'bg-slate-900 text-white dark:bg-amber-500 dark:text-slate-950 shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon size={14} className="shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Main Content Area (single card layer for sub-pages; overview manages its own grid cards) */}
      <div
        className={
          isOverview
            ? 'min-h-[500px]'
            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xs min-h-[500px]'
        }
      >
        <ErrorBoundary fallbackTitle="Accounting Module Encountered an Issue">
          {activeTab === 'overview' && (
            <AccountingOverview
              user={user}
              onSelectTab={(t) => handleSelectTab(t)}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          )}
          {activeTab === 'investments' && (
            <InvestmentsTab
              user={user}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          )}
          {activeTab === 'purchases' && (
            <CompanyPurchasesTab
              user={user}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          )}
          {activeTab === 'losses' && (
            <CompanyLossesTab
              user={user}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          )}
          {activeTab === 'loss_orders' && (
            <LossMakingOrdersTab
              user={user}
              subBrands={subBrands}
              globalBrandFilter={globalBrandFilter}
            />
          )}
          {activeTab === 'platforms' && (
            <PaymentPlatformTab
              user={user}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          )}
          {activeTab === 'receivables' && (
            <OtherReceivablesTab
              user={user}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          )}
          {activeTab === 'expenses' && (
            <ExpensesTab
              user={user}
              subBrands={subBrands}
              companySettings={companySettings}
              globalBrandFilter={globalBrandFilter}
            />
          )}
        </ErrorBoundary>
      </div>
    </div>
  );
};
