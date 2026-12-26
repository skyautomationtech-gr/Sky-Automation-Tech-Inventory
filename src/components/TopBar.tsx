import React, { Suspense, useState, useEffect, useRef } from 'react';
import { 
  Search, 
  Menu, 
  CheckCircle2, 
  Clock, 
  LogOut, 
  Settings, 
  User as UserIcon, 
  ShieldCheck, 
  ArrowRight,
  Package,
  Receipt,
  ShoppingBag,
  Contact,
  X,
  Building2,
  Calendar,
  ChevronDown
} from 'lucide-react';
import { UserProfile, Product, CompanySettings, RolePermissionsMap } from '../types';
import NotificationCenter from './NotificationCenter';
import { LiveClockWidget } from './LiveClockWidget';
import { ThemeToggle } from '../design-system/ThemeToggle';
import { TAB_DIRECTORY } from './Breadcrumbs';
import { auth } from '../firebase/config';
import { buildSidebarGroups, findActiveNavigationMatch } from '../navigation/sidebarConfig';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const GlobalSearchPalette = lazyWithRetry(
  () => import('./GlobalSearchPalette'),
  'src/components/GlobalSearchPalette.tsx',
  { exportName: 'GlobalSearchPalette', compact: true, label: 'Global Search' }
);

interface TopBarProps {
  currentTab: string;
  currentSubAction?: string;
  onNavigate: (tab: string, subAction?: string, initialId?: string | null) => void;
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  rolePermissionsReady?: boolean;
  products?: Product[];
  companySettings: CompanySettings | null;
  onLogout: () => void;
  isSidebarCollapsed: boolean;
  onToggleSidebarCollapse: () => void;
  onOpenMobileSidebar: () => void;
  dataLoading?: boolean;
  onToggleTheme?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  currentTab,
  currentSubAction,
  onNavigate,
  user,
  rolePermissions = null,
  rolePermissionsReady = false,
  products = [],
  companySettings,
  onLogout,
  isSidebarCollapsed,
  onToggleSidebarCollapse,
  onOpenMobileSidebar,
  dataLoading = false,
  onToggleTheme,
}) => {
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  
  const userMenuRef = useRef<HTMLDivElement>(null);

  // Close user menu on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Global keyboard shortcut events forwarded from App.tsx
  useEffect(() => {
    const handleToggleSearch = () => setIsSearchOpen(prev => !prev);
    const handleCloseModals = () => {
      setIsSearchOpen(false);
      setIsUserMenuOpen(false);
    };

    window.addEventListener('open-global-search', handleToggleSearch);
    window.addEventListener('close-all-modals', handleCloseModals);

    return () => {
      window.removeEventListener('open-global-search', handleToggleSearch);
      window.removeEventListener('close-all-modals', handleCloseModals);
    };
  }, []);

  const navGroups = React.useMemo(
    () => buildSidebarGroups({ user, rolePermissions }),
    [user, rolePermissions]
  );
  const activeNavMatch = React.useMemo(
    () => findActiveNavigationMatch(navGroups, currentTab, currentSubAction),
    [navGroups, currentTab, currentSubAction]
  );
  const tabMeta = TAB_DIRECTORY[currentTab] || {
    group: 'Workspace',
    label: currentTab.replace(/_/g, ' '),
    icon: Package
  };
  const activePageTitle = activeNavMatch?.subItem?.label || activeNavMatch?.group.title || tabMeta.label;

  const getRoleBadgeColor = (role?: string) => {
    switch (role) {
      case 'superadmin':
        return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30';
      case 'admin':
        return 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30';
      case 'manager':
        return 'bg-purple-500/15 text-purple-600 dark:text-purple-400 border-purple-500/30';
      default:
        return 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30';
    }
  };

  return (
    <>
      <header className="sticky top-0 z-30 h-14 w-full max-w-full box-border bg-white/85 dark:bg-[#111a2e]/78 backdrop-blur-xl border-b border-slate-200/85 dark:border-white/8 px-3.5 lg:px-5 flex items-center justify-between gap-2 lg:gap-3 transition-colors shadow-[0_4px_20px_rgba(2,6,23,0.16)] shrink-0">
        
        {/* Left Zone: Mobile Menu + Page Title Only */}
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {/* Mobile Menu Button */}
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            className="sm-btn-press lg:hidden flex items-center justify-center w-9.5 h-9.5 rounded-xl bg-white/80 dark:bg-[#151f36]/80 border border-slate-200/90 dark:border-white/10 text-slate-700 dark:text-[#e8ecf5] hover:bg-slate-100 dark:hover:bg-[#1c2944] shadow-2xs shrink-0 cursor-pointer transition-colors"
            aria-label="Open navigation menu"
            title="মেনু খুলুন"
          >
            <Menu size={18} />
          </button>

          {/* Page Title */}
          <div className="min-w-0 flex items-center gap-2">
            <h2 className="text-base lg:text-lg font-semibold text-slate-900 dark:text-[#e8ecf5] tracking-tight truncate leading-tight whitespace-nowrap">
              {activePageTitle}
            </h2>
            {dataLoading && (
              <span className="inline-flex items-center gap-1 text-[10px] text-amber-500 dark:text-amber-400 font-mono shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
                Syncing
              </span>
            )}
          </div>
        </div>

        {/* Center Zone: Search Bar */}
        <div className="flex-[0_1_300px] min-w-0 max-w-[340px] flex items-center justify-center shrink">
          {/* Desktop Search Bar */}
          <button
            type="button"
            onClick={() => setIsSearchOpen(true)}
            className="hidden xl:flex w-full min-w-[200px] h-9 px-3 rounded-xl bg-slate-100/90 dark:bg-[#151f36]/75 hover:bg-slate-200/70 dark:hover:bg-[#1c2944]/90 border border-slate-200/90 dark:border-white/8 hover:dark:border-[#d4af37]/35 text-slate-500 dark:text-[#94a3b8] text-xs items-center justify-between transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#d4af37]/40 group"
          >
            <div className="flex items-center gap-2 min-w-0 truncate">
              <Search size={14} className="text-slate-400 dark:text-[#94a3b8] group-hover:text-[#d4af37] transition-colors shrink-0" />
              <span className="truncate">Search anything… (Ctrl+K)</span>
            </div>
            <kbd className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono font-bold rounded-md bg-white dark:bg-[#0f172b]/80 text-slate-500 dark:text-[#94a3b8] border border-slate-200 dark:border-white/10 shrink-0 ml-2">
              <span className="text-[11px]">⌘</span>K
            </kbd>
          </button>

          {/* Compact Search Icon Button (Below 1280px / xl) */}
          <button
            type="button"
            onClick={() => setIsSearchOpen(true)}
            className="sm-btn-press xl:hidden flex items-center justify-center w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#151f36]/80 border border-slate-200/80 dark:border-white/10 text-slate-600 dark:text-[#94a3b8] hover:text-slate-900 dark:hover:text-[#e8ecf5] hover:bg-slate-200 dark:hover:bg-[#1c2944] transition-colors cursor-pointer shrink-0"
            title="Search anything… (Ctrl+K)"
            aria-label="Open global search"
          >
            <Search size={16} />
          </button>
        </div>

        {/* Right Zone: Date/Time widget, Notifications, Theme toggle */}
        <div className="flex items-center gap-1.5 lg:gap-2.5 whitespace-nowrap shrink-0">

          {/* Date/Time Widget (isolated interval prevents TopBar/NotificationCenter re-renders) */}
          <LiveClockWidget variant="topbar" />

          {/* Notification Center */}
          {user && auth?.currentUser && (
            <div className="shrink-0">
              <NotificationCenter
                user={user}
                rolePermissions={rolePermissions}
                rolePermissionsReady={rolePermissionsReady}
                products={products}
                currentTab={currentTab}
                currentSubAction={currentSubAction}
                onNavigate={onNavigate}
              />
            </div>
          )}

          <div className="shrink-0">
            <ThemeToggle />
          </div>

        </div>
      </header>

      {/* Global Command Palette Search Modal */}
      {isSearchOpen && (
        <Suspense fallback={null}>
          <GlobalSearchPalette
            isOpen={isSearchOpen}
            onClose={() => setIsSearchOpen(false)}
            onNavigate={onNavigate}
            user={user}
            rolePermissions={rolePermissions}
            products={products}
            onToggleTheme={onToggleTheme}
            onLogout={onLogout}
          />
        </Suspense>
      )}
    </>
  );
};
