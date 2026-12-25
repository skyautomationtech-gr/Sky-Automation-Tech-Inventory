import React, { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import {
  LogOut,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { RolePermissionsMap, SubBrand, UserProfile } from '../types';
import {
  SidebarBadgeCounts,
  SidebarGroup,
  SidebarSubItem,
  buildSidebarGroups,
  findActiveNavigationMatch,
  isSidebarSubItemActive,
} from '../navigation/sidebarConfig';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  getUserAllowedSubBrandIds,
} from '../utils/subBrands';
import { APP_LOGO_URL, resolveAppLogoUrl } from '../utils/brandLogos';
import { getImageUrl } from '../utils/imgUrl';

interface SidebarProps {
  currentTab: string;
  currentSubAction?: string;
  setCurrentTab: (tab: string, subAction?: string, initialId?: string | null) => void;
  onNavigate: (tab: string, subAction?: string, initialId?: string | null) => void;
  user: UserProfile | null;
  rolePermissions?: RolePermissionsMap | null;
  badges?: SidebarBadgeCounts;
  onLogout: () => void;
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
  companyName: string;
  logoUrl?: string;
  isCollapsed?: boolean;
  setIsCollapsed?: (collapsed: boolean) => void;
  subBrands?: SubBrand[];
  globalBrandFilter?: string;
  onGlobalBrandFilterChange?: (brandFilter: string) => void;
  dirtySettingsSlugs?: ReadonlyArray<string>;
}

function formatRoleLabel(role?: string): string {
  if (!role) return 'Staff';
  if (role === 'superadmin' || role === 'super_admin') return 'Super Admin';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

export default function Sidebar({
  currentTab,
  currentSubAction,
  setCurrentTab,
  onNavigate,
  user,
  rolePermissions = null,
  badges = {},
  onLogout,
  isOpen,
  setIsOpen,
  companyName,
  logoUrl,
  isCollapsed = false,
  setIsCollapsed,
  subBrands = [],
  globalBrandFilter = 'ALL',
  onGlobalBrandFilterChange,
  dirtySettingsSlugs = [],
}: SidebarProps) {
  const storageKey = `sat_sidebar_open_group_${user?.id || 'guest'}`;

  const activeSellingSubBrands = useMemo(
    () => getSellingSubBrands(subBrands, { includeInactive: false }),
    [subBrands]
  );

  const userAllowedBrandIds = useMemo(
    () => getUserAllowedSubBrandIds(user, subBrands),
    [user, subBrands]
  );

  const isAdminOrSuperAdmin =
    user?.role === 'superadmin' || user?.role === 'admin' || (user?.role as string) === 'super_admin';

  const visibleBrandOptions = useMemo(() => {
    if (isAdminOrSuperAdmin) return activeSellingSubBrands;
    if (userAllowedBrandIds.length === 0) return activeSellingSubBrands;
    return activeSellingSubBrands.filter((sb) => userAllowedBrandIds.includes(sb.shortCode));
  }, [isAdminOrSuperAdmin, activeSellingSubBrands, userAllowedBrandIds]);

  const activeBrandMeta = useMemo(() => {
    if (!globalBrandFilter || globalBrandFilter === 'ALL') return null;
    if (globalBrandFilter === 'LEGACY_SAT') return formatBrandBadgeMeta('SAT', subBrands);
    return formatBrandBadgeMeta(globalBrandFilter, subBrands);
  }, [globalBrandFilter, subBrands]);

  const menuGroups = useMemo(
    () => buildSidebarGroups({ user, rolePermissions, badges }),
    [user, rolePermissions, badges]
  );

  const activeMatch = useMemo(
    () => findActiveNavigationMatch(menuGroups, currentTab, currentSubAction),
    [menuGroups, currentTab, currentSubAction]
  );

  const [openGroupId, setOpenGroupId] = useState<string | null>(() => {
    const activeGroup = activeMatch?.group;
    if (activeGroup && !activeGroup.singleTab) {
      return activeGroup.id;
    }
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved && menuGroups.some((g) => g.id === saved && !g.singleTab)) {
        return saved;
      }
    } catch {}
    return 'inventory';
  });

  // Collapsed flyout state
  const [hoveredFlyout, setHoveredFlyout] = useState<{
    groupId: string;
    top: number;
  } | null>(null);
  const flyoutContainerRef = useRef<HTMLDivElement>(null);
  const navTrackRef = useRef<HTMLDivElement>(null);
  const groupBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const subBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const closeFlyoutTimerRef = useRef<number | null>(null);

  // Shared GPU-composited sliding golden highlight state
  const [indicator, setIndicator] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
    ready: boolean;
  }>({ x: 0, y: 0, w: 0, h: 0, ready: false });

  // Restore remembered group on user change if on Dashboard
  useEffect(() => {
    if (activeMatch?.group && !activeMatch.group.singleTab) {
      setOpenGroupId(activeMatch.group.id);
      try {
        localStorage.setItem(storageKey, activeMatch.group.id);
      } catch {}
      return;
    }
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved && menuGroups.some((g) => g.id === saved && !g.singleTab)) {
        setOpenGroupId(saved);
      }
    } catch {}
  }, [storageKey]);

  // Auto-open the group containing the active page on navigation
  useEffect(() => {
    if (activeMatch?.group && !activeMatch.group.singleTab) {
      setOpenGroupId(activeMatch.group.id);
      try {
        localStorage.setItem(storageKey, activeMatch.group.id);
      } catch {}
    }
  }, [activeMatch?.group?.id, activeMatch?.group?.singleTab, storageKey]);

  // Close flyout on outside click or collapse toggle
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        flyoutContainerRef.current &&
        !flyoutContainerRef.current.contains(e.target as Node)
      ) {
        setHoveredFlyout(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!isCollapsed) {
      setHoveredFlyout(null);
    }
  }, [isCollapsed]);

  const activeTargetElement = useCallback((): HTMLButtonElement | null => {
    if (!activeMatch?.group) return null;
    if (isCollapsed || activeMatch.group.singleTab) {
      return groupBtnRefs.current[activeMatch.group.id] || null;
    }
    if (activeMatch.subItem && openGroupId === activeMatch.group.id) {
      return (
        subBtnRefs.current[activeMatch.subItem.id] ||
        groupBtnRefs.current[activeMatch.group.id] ||
        null
      );
    }
    return groupBtnRefs.current[activeMatch.group.id] || null;
  }, [activeMatch, isCollapsed, openGroupId]);

  const measureIndicator = useCallback(() => {
    const track = navTrackRef.current;
    const target = activeTargetElement();
    if (!track || !target) {
      setIndicator((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }

    const w = target.offsetWidth;
    const h = target.offsetHeight;
    if (w <= 0 || h <= 0) return;

    // Walk offsetParent chain up to navTrackRef so hover translate3d(2px,0,0) does not offset resting box
    let x = 0;
    let y = 0;
    let cur: HTMLElement | null = target;
    let matchedTrack = false;
    while (cur) {
      if (cur === track) {
        matchedTrack = true;
        break;
      }
      x += cur.offsetLeft;
      y += cur.offsetTop;
      cur = cur.offsetParent as HTMLElement | null;
    }

    if (!matchedTrack) {
      const trackRect = track.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      x = targetRect.left - trackRect.left;
      y = targetRect.top - trackRect.top;
    }

    setIndicator((prev) => {
      if (
        prev.ready &&
        Math.abs(prev.x - x) < 0.5 &&
        Math.abs(prev.y - y) < 0.5 &&
        Math.abs(prev.w - w) < 0.5 &&
        Math.abs(prev.h - h) < 0.5
      ) {
        return prev;
      }
      return { x, y, w, h, ready: true };
    });
  }, [activeTargetElement]);

  useLayoutEffect(() => {
    measureIndicator();
  }, [measureIndicator, currentTab, currentSubAction, openGroupId, isCollapsed, isOpen, menuGroups.length]);

  useEffect(() => {
    const track = navTrackRef.current;
    const rafId = window.requestAnimationFrame(() => measureIndicator());
    const onResize = () => measureIndicator();
    window.addEventListener('resize', onResize);

    let ro: ResizeObserver | null = null;
    if (track && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measureIndicator());
      ro.observe(track);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [measureIndicator]);

  const handleToggleGroup = (groupId: string) => {
    setOpenGroupId((prev) => {
      const next = prev === groupId ? null : groupId;
      if (next) {
        try {
          localStorage.setItem(storageKey, next);
        } catch {}
      }
      return next;
    });
  };

  const handleSelectSubItem = (sub: SidebarSubItem, groupId: string) => {
    setOpenGroupId(groupId);
    try {
      localStorage.setItem(storageKey, groupId);
    } catch {}
    setCurrentTab(sub.tab, sub.subAction);
    setHoveredFlyout(null);
    setIsOpen(false);
  };

  const handleSelectSingleGroup = (group: SidebarGroup) => {
    if (!group.singleTab) return;
    setCurrentTab(group.singleTab);
    setHoveredFlyout(null);
    setIsOpen(false);
  };

  const openFlyoutForElement = (groupId: string, el: HTMLElement) => {
    if (closeFlyoutTimerRef.current) {
      window.clearTimeout(closeFlyoutTimerRef.current);
      closeFlyoutTimerRef.current = null;
    }
    const rect = el.getBoundingClientRect();
    const maxTop = Math.max(12, window.innerHeight - 360);
    const clampedTop = Math.min(Math.max(12, rect.top), maxTop);
    setHoveredFlyout({ groupId, top: clampedTop });
  };

  const scheduleCloseFlyout = () => {
    if (closeFlyoutTimerRef.current) {
      window.clearTimeout(closeFlyoutTimerRef.current);
    }
    closeFlyoutTimerRef.current = window.setTimeout(() => {
      setHoveredFlyout(null);
    }, 140);
  };

  const cancelCloseFlyout = () => {
    if (closeFlyoutTimerRef.current) {
      window.clearTimeout(closeFlyoutTimerRef.current);
      closeFlyoutTimerRef.current = null;
    }
  };

  const renderBadgeCount = (sub: SidebarSubItem, isActive: boolean) => {
    if (!sub.badgeCount || sub.badgeCount <= 0) return null;
    const toneClasses = isActive
      ? 'bg-slate-950/15 dark:bg-[#F7E396]/15 text-slate-950 dark:text-[#F7E396] border-slate-950/25 dark:border-[#D4AF37]/40'
      : sub.badgeTone === 'danger'
        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
        : sub.badgeTone === 'amber'
          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35'
          : 'bg-slate-200/85 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300/70 dark:border-slate-700';

    return (
      <span
        className={`px-1.5 py-0.5 text-[10px] font-mono font-bold rounded-full border leading-none shrink-0 ${toneClasses}`}
      >
        {sub.badgeCount}
      </span>
    );
  };

  const activeFlyoutGroup = hoveredFlyout
    ? menuGroups.find((g) => g.id === hoveredFlyout.groupId)
    : null;

  const basePillWidth = isCollapsed ? 44 : 220;
  const basePillHeight = 36;

  return (
    <>
      {/* Mobile Drawer Backdrop (Always mounted for smooth opacity + backdrop blur fade) */}
      <div
        aria-hidden={!isOpen}
        onClick={() => setIsOpen(false)}
        className={`lg:hidden fixed inset-0 z-40 bg-slate-950/45 backdrop-blur-md transition-opacity duration-240 ease-out ${
          isOpen
            ? 'opacity-100 pointer-events-auto'
            : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Sidebar Container (Translucent Glass + Subtle Drifting Warm Mesh) */}
      <aside
        className={`
          sat-sidebar-glass fixed inset-y-0 left-0 z-40 flex flex-col justify-between
          text-slate-800 dark:text-slate-100 w-64
          transition-[transform,width] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]
          ${isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
          ${isCollapsed ? 'lg:w-[76px]' : 'lg:w-[260px]'}
          lg:relative lg:top-0 lg:h-screen lg:shrink-0 lg:flex-none
        `}
      >
        {/* Subtle Slowly Drifting Warm Mesh Background (GPU transform/opacity only) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden z-0"
        >
          <div className="sat-sidebar-mesh-orb-a absolute -top-20 -left-16 w-64 h-64 rounded-full blur-2xl" />
          <div className="sat-sidebar-mesh-orb-b absolute -bottom-20 -right-16 w-72 h-72 rounded-full blur-2xl" />
        </div>

        {/* Brand Header Glass Card */}
        <div className="relative z-10 px-2.5 pt-2.5 pb-1.5 shrink-0">
          {!isCollapsed ? (
            <div className="sat-sidebar-card rounded-2xl px-2.5 py-2 flex items-center justify-between gap-2">
              <div
                onClick={() => setIsCollapsed && setIsCollapsed(!isCollapsed)}
                className="flex items-center gap-2.5 min-w-0 cursor-pointer flex-1"
                title="Collapse sidebar"
              >
                <div className="w-9 h-9 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-[#D4AF37]/30 flex items-center justify-center p-0.5 shrink-0 shadow-xs">
                  <img
                    src={getImageUrl(resolveAppLogoUrl(logoUrl), { width: 120 })}
                    alt="Sky Automation Tech"
                    loading="lazy"
                    className="w-full h-full rounded-lg object-contain"
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = APP_LOGO_URL;
                    }}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <h1 className="text-slate-900 dark:text-slate-50 font-extrabold tracking-tight text-xs uppercase truncate leading-tight font-sans">
                    {companyName || 'Sky Automation Tech'}
                  </h1>
                  <p className="text-[9.5px] font-semibold text-amber-800 dark:text-[#E2C255] font-mono tracking-wider uppercase truncate mt-0.5">
                    Parent Importer HQ
                  </p>
                </div>
              </div>

              {setIsCollapsed && (
                <button
                  type="button"
                  onClick={() => setIsCollapsed(!isCollapsed)}
                  className="p-1.5 rounded-xl text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white hover:bg-slate-900/5 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                  title="Collapse sidebar"
                  aria-label="Collapse sidebar"
                >
                  <PanelLeftClose size={17} />
                </button>
              )}
            </div>
          ) : (
            <div className="sat-sidebar-card rounded-2xl p-1.5 flex items-center justify-center relative group">
              <div
                onClick={() => setIsCollapsed && setIsCollapsed(!isCollapsed)}
                className="w-9 h-9 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-[#D4AF37]/30 flex items-center justify-center p-0.5 cursor-pointer shadow-xs hover:border-[#D4AF37] transition-colors"
                title="Expand sidebar"
              >
                <img
                  src={getImageUrl(resolveAppLogoUrl(logoUrl), { width: 120 })}
                  alt="Sky Automation Tech"
                  loading="lazy"
                  className="w-full h-full rounded-lg object-contain"
                  onError={(e) => {
                    e.currentTarget.onerror = null;
                    e.currentTarget.src = APP_LOGO_URL;
                  }}
                />
              </div>
              {setIsCollapsed && (
                <button
                  type="button"
                  onClick={() => setIsCollapsed(!isCollapsed)}
                  className="absolute -right-1 -bottom-1 w-5 h-5 rounded-full bg-[#D4AF37] text-slate-950 flex items-center justify-center shadow-md opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                  title="Expand sidebar"
                  aria-label="Expand sidebar"
                >
                  <PanelLeftOpen size={12} />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Selling Brand Scope Switcher (Sidebar-only; never placed in TopBar) */}
        {onGlobalBrandFilterChange && (
          <div className="relative z-10 px-3 py-2 border-y border-slate-200/60 dark:border-slate-800/70 bg-white/35 dark:bg-slate-900/35 shrink-0">
            {isCollapsed ? (
              <button
                type="button"
                onClick={() => {
                  if (!isAdminOrSuperAdmin && visibleBrandOptions.length <= 1) return;
                  const cycleOrder = [
                    'ALL',
                    ...visibleBrandOptions.map((b) => b.shortCode),
                    ...(isAdminOrSuperAdmin ? ['LEGACY_SAT'] : []),
                  ];
                  const idx = cycleOrder.indexOf(globalBrandFilter || 'ALL');
                  const next = cycleOrder[(idx + 1) % cycleOrder.length] || 'ALL';
                  onGlobalBrandFilterChange(next);
                }}
                title={
                  activeBrandMeta
                    ? `Active Scope: ${activeBrandMeta.label} (Click to switch)`
                    : 'Active Scope: All Selling Brands (Click to switch)'
                }
                className="w-full flex items-center justify-center py-1.5 rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-white/80 dark:bg-slate-900/80 text-slate-800 dark:text-slate-100 text-[10px] font-mono font-bold cursor-pointer hover:border-[#D4AF37] transition-colors"
                style={
                  activeBrandMeta
                    ? {
                        color: activeBrandMeta.accentColor,
                        borderColor: activeBrandMeta.badgeStyle.borderColor,
                        backgroundColor: activeBrandMeta.badgeStyle.backgroundColor,
                      }
                    : undefined
                }
              >
                {activeBrandMeta ? activeBrandMeta.shortLabel.slice(0, 4) : 'ALL'}
              </button>
            ) : !isAdminOrSuperAdmin && visibleBrandOptions.length === 1 ? (
              <div className="space-y-1">
                <span className="text-[9.5px] font-mono font-bold uppercase tracking-widest text-slate-600 dark:text-slate-400 block">
                  Assigned Brand
                </span>
                <div
                  className="px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-2"
                  style={
                    formatBrandBadgeMeta(visibleBrandOptions[0].shortCode, subBrands).badgeStyle
                  }
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: visibleBrandOptions[0].accentColor }}
                  />
                  <span className="truncate">
                    {visibleBrandOptions[0].name} ({visibleBrandOptions[0].shortCode})
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[9.5px] font-mono font-bold uppercase tracking-widest text-slate-600 dark:text-slate-400">
                    Selling Brand Scope
                  </span>
                  {activeBrandMeta && (
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: activeBrandMeta.accentColor }}
                    />
                  )}
                </div>
                <select
                  value={globalBrandFilter || 'ALL'}
                  onChange={(e) => onGlobalBrandFilterChange(e.target.value)}
                  aria-label="Selling Brand Scope"
                  className="w-full bg-white/80 dark:bg-slate-900/80 border border-slate-200/90 dark:border-slate-700/80 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-[#D4AF37]/50 cursor-pointer"
                >
                  <option value="ALL">All Selling Brands</option>
                  {visibleBrandOptions.map((sb) => (
                    <option key={sb.shortCode} value={sb.shortCode}>
                      {sb.name} ({sb.shortCode})
                    </option>
                  ))}
                  {isAdminOrSuperAdmin && (
                    <option value="LEGACY_SAT">Legacy Records (SAT)</option>
                  )}
                </select>
              </div>
            )}
          </div>
        )}

        {/* Navigation Menu (Accordion Groups + Shared Sliding Golden Highlight) */}
        <div
          ref={flyoutContainerRef}
          className="relative z-10 flex-1 px-2.5 py-3 overflow-y-auto overflow-x-hidden min-h-0 custom-scrollbar"
        >
          <div ref={navTrackRef} className="relative space-y-1.5">
            {/* Shared GPU-composited sliding golden glass indicator */}
            <div
              aria-hidden="true"
              style={{
                width: `${basePillWidth}px`,
                height: `${basePillHeight}px`,
                transformOrigin: 'top left',
                opacity: indicator.ready ? 1 : 0,
                transform: indicator.ready
                  ? `translate3d(${indicator.x}px, ${indicator.y}px, 0) scale(${
                      indicator.w / basePillWidth
                    }, ${indicator.h / basePillHeight})`
                  : 'translate3d(0, 0, 0) scale(0.95)',
              }}
              className="sat-sidebar-active-pill pointer-events-none absolute top-0 left-0 z-0 rounded-xl"
            />

            {menuGroups.map((group) => {
              const GroupIcon = group.icon;
              const isSingle = Boolean(group.singleTab);
              const isGroupActive = activeMatch?.group.id === group.id;
              const isExpanded = !isSingle && openGroupId === group.id;
              const isGroupPillTarget =
                isGroupActive && (isCollapsed || isSingle || !isExpanded);

              // Collapsed Sidebar: Icon-only rail + hover/click flyout
              if (isCollapsed) {
                return (
                  <div
                    key={group.id}
                    className="relative flex justify-center"
                    onMouseEnter={(e) => {
                      if (!isSingle) {
                        openFlyoutForElement(group.id, e.currentTarget);
                      }
                    }}
                    onMouseLeave={() => {
                      if (!isSingle) {
                        scheduleCloseFlyout();
                      }
                    }}
                  >
                    <button
                      ref={(el) => {
                        groupBtnRefs.current[group.id] = el;
                      }}
                      type="button"
                      onClick={(e) => {
                        if (isSingle) {
                          handleSelectSingleGroup(group);
                        } else if (hoveredFlyout?.groupId === group.id) {
                          setHoveredFlyout(null);
                        } else {
                          openFlyoutForElement(group.id, e.currentTarget);
                        }
                      }}
                      className={`
                        sat-nav-item relative z-10 w-11 h-10 flex items-center justify-center rounded-xl cursor-pointer group focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]
                        ${isGroupPillTarget
                          ? 'text-slate-950 dark:text-[#F7E396]'
                          : 'sat-nav-item-idle text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                        }
                      `}
                      title={group.title}
                      aria-label={group.title}
                      aria-expanded={!isSingle ? hoveredFlyout?.groupId === group.id : undefined}
                    >
                      <GroupIcon
                        size={18}
                        className={`shrink-0 transition-colors duration-150 ${
                          isGroupPillTarget
                            ? 'text-slate-950 dark:text-[#F7E396]'
                            : 'text-slate-600 dark:text-slate-300 group-hover:text-amber-700 dark:group-hover:text-[#E2C255]'
                        }`}
                      />
                      {group.badgeText && (
                        <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-950" />
                      )}
                    </button>
                  </div>
                );
              }

              // Single top-level item (Dashboard)
              if (isSingle) {
                return (
                  <button
                    key={group.id}
                    ref={(el) => {
                      groupBtnRefs.current[group.id] = el;
                    }}
                    type="button"
                    onClick={() => handleSelectSingleGroup(group)}
                    title={group.title}
                    className={`
                      sat-nav-item relative z-10 w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs cursor-pointer group focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]
                      ${isGroupActive
                        ? 'text-slate-950 dark:text-[#F7E396] font-bold'
                        : 'sat-nav-item-idle font-medium text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                      }
                    `}
                  >
                    <GroupIcon
                      size={18}
                      className={`shrink-0 transition-colors duration-150 ${
                        isGroupActive
                          ? 'text-slate-950 dark:text-[#F7E396]'
                          : 'text-slate-600 dark:text-slate-300 group-hover:text-amber-700 dark:group-hover:text-[#E2C255]'
                      }`}
                    />
                    <span className="truncate flex-1 text-left">{group.title}</span>
                  </button>
                );
              }

              // Expandable Accordion Group
              return (
                <div key={group.id} className="space-y-1">
                  <button
                    ref={(el) => {
                      groupBtnRefs.current[group.id] = el;
                    }}
                    type="button"
                    onClick={() => handleToggleGroup(group.id)}
                    title={group.title}
                    aria-expanded={isExpanded}
                    className={`
                      sat-nav-item relative z-10 w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs cursor-pointer group focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]
                      ${isGroupPillTarget
                        ? 'text-slate-950 dark:text-[#F7E396] font-bold'
                        : isGroupActive
                          ? 'bg-amber-500/10 dark:bg-[#D4AF37]/10 text-amber-900 dark:text-[#E2C255] font-semibold'
                          : 'sat-nav-item-idle font-medium text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                      }
                    `}
                  >
                    <GroupIcon
                      size={18}
                      className={`shrink-0 transition-colors duration-150 ${
                        isGroupPillTarget
                          ? 'text-slate-950 dark:text-[#F7E396]'
                          : isGroupActive
                            ? 'text-amber-700 dark:text-[#E2C255]'
                            : 'text-slate-600 dark:text-slate-300 group-hover:text-amber-700 dark:group-hover:text-[#E2C255]'
                      }`}
                    />
                    <span className="truncate flex-1 text-left">{group.title}</span>

                    {group.badgeText && (
                      <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 uppercase shrink-0">
                        {group.badgeText}
                      </span>
                    )}

                    <ChevronRight
                      size={14}
                      className={`shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                        isExpanded
                          ? 'rotate-90 text-amber-800 dark:text-[#E2C255]'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    />
                  </button>

                  {/* Animated Accordion Panel (smooth grid-rows + staggered sub-items) */}
                  <div
                    onTransitionEnd={(e) => {
                      if (e.propertyName === 'grid-template-rows') {
                        measureIndicator();
                      }
                    }}
                    className={`grid transition-[grid-template-rows,opacity] duration-220 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                      isExpanded
                        ? 'grid-rows-[1fr] opacity-100'
                        : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                    }`}
                  >
                    <div className="overflow-hidden">
                      <nav className="pl-3.5 ml-4 border-l border-slate-300/75 dark:border-slate-700/70 space-y-0.5 py-0.5">
                        {group.items.map((sub, subIdx) => {
                          const subActive = isSidebarSubItemActive(
                            sub,
                            currentTab,
                            currentSubAction
                          );
                          const SubIcon = sub.icon || ChevronRight;
                          const isDirtySetting =
                            sub.tab === 'settings' &&
                            Boolean(sub.subAction) &&
                            dirtySettingsSlugs.includes(sub.subAction!);
                          return (
                            <button
                              key={sub.id}
                              ref={(el) => {
                                subBtnRefs.current[sub.id] = el;
                              }}
                              type="button"
                              onClick={() => handleSelectSubItem(sub, group.id)}
                              title={sub.label}
                              style={
                                isExpanded
                                  ? ({
                                      '--sat-stagger': `${Math.min(subIdx, 10) * 24}ms`,
                                    } as React.CSSProperties)
                                  : undefined
                              }
                              className={`
                                sat-nav-item relative z-10 w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs cursor-pointer group focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]
                                ${isExpanded ? 'sat-subitem-enter' : ''}
                                ${subActive
                                  ? 'text-slate-950 dark:text-[#F7E396] font-bold'
                                  : 'sat-nav-item-idle font-medium text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                                }
                              `}
                            >
                              <SubIcon
                                size={13}
                                className={`shrink-0 transition-colors duration-150 ${
                                  subActive
                                    ? 'text-slate-950 dark:text-[#F7E396]'
                                    : 'text-slate-500 dark:text-slate-400 group-hover:text-amber-700 dark:group-hover:text-[#E2C255]'
                                }`}
                              />
                              <span className="truncate flex-1 text-left">
                                {sub.label}
                              </span>
                              {isDirtySetting && (
                                <span
                                  aria-label="Unsaved changes"
                                  title="Unsaved changes"
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    subActive ? 'bg-slate-950 dark:bg-[#F7E396]' : 'bg-amber-600 dark:bg-amber-400'
                                  }`}
                                />
                              )}
                              {renderBadgeCount(sub, subActive)}
                            </button>
                          );
                        })}
                      </nav>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Collapsed Flyout Menu */}
          {isCollapsed && activeFlyoutGroup && hoveredFlyout && (
            <div
              style={{ top: `${hoveredFlyout.top}px` }}
              onMouseEnter={cancelCloseFlyout}
              onMouseLeave={scheduleCloseFlyout}
              className="fixed left-[76px] ml-2 z-50 w-64 max-h-[calc(100vh-24px)] overflow-y-auto rounded-2xl sat-sidebar-glass border border-slate-200/90 dark:border-[#D4AF37]/25 shadow-2xl p-2 space-y-1 animate-fade-in"
            >
              <div className="px-2.5 py-1.5 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-50 truncate">
                  {activeFlyoutGroup.title}
                </span>
                {activeFlyoutGroup.badgeText && (
                  <span className="px-1.5 py-0.5 text-[9px] font-mono font-bold rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 uppercase shrink-0">
                    {activeFlyoutGroup.badgeText}
                  </span>
                )}
              </div>
              <div className="space-y-0.5 pt-0.5">
                {activeFlyoutGroup.items.map((sub, subIdx) => {
                  const subActive = isSidebarSubItemActive(
                    sub,
                    currentTab,
                    currentSubAction
                  );
                  const SubIcon = sub.icon || ChevronRight;
                  const isDirtySetting =
                    sub.tab === 'settings' &&
                    Boolean(sub.subAction) &&
                    dirtySettingsSlugs.includes(sub.subAction!);
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => handleSelectSubItem(sub, activeFlyoutGroup.id)}
                      title={sub.label}
                      style={{
                        '--sat-stagger': `${Math.min(subIdx, 10) * 20}ms`,
                      } as React.CSSProperties}
                      className={`sat-nav-item sat-subitem-enter w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs cursor-pointer text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37] ${
                        subActive
                          ? 'sat-sidebar-active-pill text-slate-950 dark:text-[#F7E396] font-bold'
                          : 'sat-nav-item-idle font-medium text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                      }`}
                    >
                      <SubIcon
                        size={13}
                        className={`shrink-0 ${
                          subActive
                            ? 'text-slate-950 dark:text-[#F7E396]'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      />
                      <span className="truncate flex-1">{sub.label}</span>
                      {isDirtySetting && (
                        <span
                          aria-label="Unsaved changes"
                          title="Unsaved changes"
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            subActive ? 'bg-slate-950 dark:bg-[#F7E396]' : 'bg-amber-600 dark:bg-amber-400'
                          }`}
                        />
                      )}
                      {renderBadgeCount(sub, subActive)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Sidebar Footer / User Mini Profile Glass Card */}
        <div className="relative z-10 px-2.5 pt-1.5 pb-2.5 shrink-0">
          {!isCollapsed ? (
            <div className="sat-sidebar-card rounded-2xl px-2.5 py-2 flex items-center justify-between gap-2.5">
              <div
                className="flex items-center gap-2.5 min-w-0 cursor-pointer hover:opacity-85 transition-opacity flex-1"
                onClick={() => {
                  onNavigate('profile');
                  setIsOpen(false);
                }}
                title="Profile Settings"
              >
                <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-600 to-amber-400 text-slate-950 font-black text-xs flex items-center justify-center uppercase shrink-0 shadow-xs">
                  {user?.name ? user.name.charAt(0) : 'U'}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-slate-50 truncate">
                    {user?.name || 'Operator'}
                  </p>
                  <p className="text-[10px] font-medium text-slate-600 dark:text-slate-300 font-mono truncate">
                    {formatRoleLabel(user?.role)}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onLogout()}
                className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                title="Sign Out"
                aria-label="Sign Out"
              >
                <LogOut size={16} />
              </button>
            </div>
          ) : (
            <div className="sat-sidebar-card rounded-2xl py-2 px-1.5 flex flex-col gap-2.5 items-center">
              <button
                type="button"
                onClick={() => {
                  onNavigate('profile');
                  setIsOpen(false);
                }}
                className="w-9 h-9 rounded-xl bg-gradient-to-tr from-amber-600 to-amber-400 text-slate-950 font-black text-xs flex items-center justify-center uppercase shadow-xs cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                title="Profile Settings"
                aria-label="Profile Settings"
              >
                {user?.name ? user.name.charAt(0) : 'U'}
              </button>
              <button
                type="button"
                onClick={() => onLogout()}
                className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                title="Sign Out"
                aria-label="Sign Out"
              >
                <LogOut size={17} />
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
