/**
 * Mocked & Static Verification Suite for Company Settings Collapsible Sidebar Group
 *
 * Verifies:
 *  1. Super Admin sees collapsible `company_settings` group with 9 sub-items in exact order, icons, NO numbers, and no `admin_company_settings` under `administration`.
 *  2. Non-Super Admin (`admin`, `manager`, `staff`) does NOT see the `company_settings` group.
 *  3. Route normalization & refresh restoration (`/settings`, `/settings/<slug>`, `?tab=settings&sub=<slug>`, `#/settings/<slug>`, legacy IDs).
 *  4. Inner `"Settings Nav"` (`Configuration Modules`) panel, mobile chip bar, and obsolete CSS rules are completely removed.
 *  5. Unsaved-changes guard triggers when switching between Company Settings sidebar sub-items, with Save & Switch / Discard & Switch wired via `actionsRef`.
 *  6. Shortcut from CustomerTrackingLinksView navigates to `('settings', 'tracking')`, and Breadcrumbs resolves `Company Settings > <sub-module>`.
 *  7. Opening Company Settings triggers 0 extra reads (`invoiceCounters` lazy-loaded only on `invoice` / `preview`).
 *
 * Strictly offline — NO production Firestore calls.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { UserProfile } from '../src/types';
import {
  buildSidebarGroups,
  findActiveNavigationMatch,
  normalizeDefaultSubAction,
} from '../src/navigation/sidebarConfig';
import {
  COMPANY_SETTINGS_NAV_ITEMS,
  DEFAULT_SETTINGS_ROUTE_SLUG,
  parseSettingsRouteFromUrl,
  settingsRouteSlugFromTab,
  settingsTabFromRouteSlug,
} from '../src/utils/companySettingsHelpers';

const root = process.cwd();
const read = (relPath: string) => fs.readFileSync(path.join(root, relPath), 'utf8');

function makeUser(role: UserProfile['role']): UserProfile {
  return {
    id: `u-${role}`,
    email: `${role}@example.com`,
    name: `Test ${role}`,
    role,
    subBrandAccess: ['GZ'],
    status: 'approved',
    createdAt: 0,
  };
}

const EXPECTED_SUB_ITEMS = [
  ['settings_parent', 'parent', 'Parent Company (HQ)'],
  ['settings_brands', 'brands', 'Selling Sub-Brands'],
  ['settings_invoice', 'invoice', 'Invoice & Payment'],
  ['settings_inventory', 'inventory', 'Inventory Thresholds'],
  ['settings_tracking', 'tracking', 'Public Tracking Portal'],
  ['settings_preview', 'preview', 'Live Invoice Preview'],
  ['settings_backup', 'backup', 'Data Backup & Export'],
  ['settings_regional', 'regional', 'General & Regional'],
  ['settings_system', 'system', 'System & Integrations'],
] as const;

// 1. Super Admin sidebar structure
{
  const groups = buildSidebarGroups({ user: makeUser('superadmin') });
  const csGroup = groups.find((g) => g.id === 'company_settings');
  assert.ok(csGroup, 'Super Admin must see the collapsible company_settings sidebar group');
  assert.equal(csGroup.title, 'Company Settings');
  assert.equal(csGroup.singleTab, undefined, 'company_settings must be a collapsible group, not a single link');
  assert.ok(csGroup.icon, 'company_settings group must have an icon');

  assert.equal(csGroup.items.length, 9, 'company_settings group must have exactly 9 sub-items');
  assert.deepEqual(
    csGroup.items.map((item) => [item.id, item.subAction, item.label]),
    EXPECTED_SUB_ITEMS.map((row) => [...row]),
    'Sub-items must match exact order, slugs, and labels'
  );

  for (const item of csGroup.items) {
    assert.equal(item.tab, 'settings', `sub-item ${item.id} must route to tab 'settings'`);
    assert.ok(item.icon, `sub-item ${item.id} must include an icon`);
    assert.equal(/\d/.test(item.label), false, `sub-item label "${item.label}" must NOT contain numbers`);
  }

  const adminGroup = groups.find((g) => g.id === 'administration');
  assert.ok(adminGroup, 'administration group must remain present');
  assert.equal(
    adminGroup.items.some((item) => item.id === 'admin_company_settings' || item.tab === 'settings'),
    false,
    'administration group must no longer contain Company Settings'
  );

  const csIdx = groups.findIndex((g) => g.id === 'company_settings');
  const adminIdx = groups.findIndex((g) => g.id === 'administration');
  assert.ok(csIdx < adminIdx, 'company_settings group should appear before administration');
  console.log('✓ Super Admin sidebar shows collapsible Company Settings group (9 items, exact order, icons, no numbers)');
}

// 2. Non-Super Admin visibility
{
  for (const role of ['admin', 'manager', 'staff'] as UserProfile['role'][]) {
    const groups = buildSidebarGroups({ user: makeUser(role) });
    assert.equal(
      groups.some((g) => g.id === 'company_settings'),
      false,
      `Role "${role}" must NOT see the Company Settings sidebar group`
    );
    assert.equal(
      groups.some((g) => g.items.some((item) => item.tab === 'settings')),
      false,
      `Role "${role}" must NOT see any settings sub-item`
    );
  }
  console.log('✓ Non-Super Admin roles (admin, manager, staff) do NOT see Company Settings group');
}

// 3. Route normalization, refresh parsing, and active matching
{
  const groups = buildSidebarGroups({ user: makeUser('superadmin') });

  assert.equal(DEFAULT_SETTINGS_ROUTE_SLUG, 'parent');
  assert.equal(normalizeDefaultSubAction('settings', undefined), 'parent');
  assert.equal(normalizeDefaultSubAction('settings', ''), 'parent');
  assert.equal(normalizeDefaultSubAction('settings', 'tracking'), 'tracking');
  assert.equal(normalizeDefaultSubAction('settings', 'subbrands'), 'brands');
  assert.equal(normalizeDefaultSubAction('settings', 'main'), 'parent');
  assert.equal(normalizeDefaultSubAction('settings', 'general'), 'regional');
  assert.equal(normalizeDefaultSubAction('settings', 'unknown_xyz'), 'parent');

  // Bare /settings redirects to parent
  assert.deepEqual(parseSettingsRouteFromUrl({ pathname: '/settings', search: '', hash: '' }), {
    isSettingsRoute: true,
    slug: 'parent',
    tabId: 'main',
  });

  // Direct URL refresh for every single one of the 9 modules
  for (const nav of COMPANY_SETTINGS_NAV_ITEMS) {
    assert.deepEqual(
      parseSettingsRouteFromUrl({ pathname: `/settings/${nav.routeSlug}`, search: '', hash: '' }),
      {
        isSettingsRoute: true,
        slug: nav.routeSlug,
        tabId: nav.id,
      },
      `Direct path /settings/${nav.routeSlug} must restore exact module`
    );
    assert.deepEqual(
      parseSettingsRouteFromUrl({ pathname: '/', search: `?tab=settings&sub=${nav.routeSlug}`, hash: '' }),
      {
        isSettingsRoute: true,
        slug: nav.routeSlug,
        tabId: nav.id,
      },
      `Query route ?tab=settings&sub=${nav.routeSlug} must restore exact module`
    );
    assert.deepEqual(
      parseSettingsRouteFromUrl({ pathname: '/', search: '', hash: `#/settings/${nav.routeSlug}` }),
      {
        isSettingsRoute: true,
        slug: nav.routeSlug,
        tabId: nav.id,
      },
      `Hash route #/settings/${nav.routeSlug} must restore exact module`
    );
    assert.equal(settingsTabFromRouteSlug(nav.routeSlug), nav.id);
    assert.equal(settingsRouteSlugFromTab(nav.id), nav.routeSlug);

    const match = findActiveNavigationMatch(groups, 'settings', nav.routeSlug);
    assert.equal(match?.group.id, 'company_settings');
    assert.equal(match?.subItem?.subAction, nav.routeSlug);
  }

  // Legacy query IDs
  assert.equal(parseSettingsRouteFromUrl({ pathname: '/', search: '?tab=settings&sub=main', hash: '' })?.slug, 'parent');
  assert.equal(parseSettingsRouteFromUrl({ pathname: '/', search: '?tab=settings&sub=subbrands', hash: '' })?.slug, 'brands');
  assert.equal(parseSettingsRouteFromUrl({ pathname: '/', search: '?tab=settings&sub=general', hash: '' })?.slug, 'regional');

  // Non-settings route returns null
  assert.equal(parseSettingsRouteFromUrl({ pathname: '/dashboard', search: '', hash: '' }), null);

  // Bare 'settings' active match falls back to first sub-item ('parent')
  const bareMatch = findActiveNavigationMatch(groups, 'settings', undefined);
  assert.equal(bareMatch?.group.id, 'company_settings');
  assert.equal(bareMatch?.subItem?.subAction, 'parent');

  console.log('✓ All 9 /settings/<slug> routes, bare /settings → parent redirect, and legacy IDs verified');
}

// 4. Static checks: inner nav removed, Finance-style accordion reused, unsaved guard, tracking shortcut, read budget
{
  const view = read('src/components/CompanySettingsView.tsx');
  for (const banned of [
    'SETTINGS NAV',
    'Configuration Modules',
    'cs-nav-rail',
    'cs-nav-indicator',
    'cs-chip-scroll',
    'pendingTabSwitch',
    'handleRequestTabSwitch',
    'activeNavIndex',
    'navIconMap',
    'COMPANY_SETTINGS_NAV_ITEMS',
  ]) {
    assert.equal(view.includes(banned), false, `CompanySettingsView.tsx must NOT contain removed "${banned}"`);
  }

  // Read budget guard: 0 extra reads on open; invoiceCounters lazy only on invoice / preview
  assert.ok(
    view.includes("(activeTab === 'invoice' || activeTab === 'preview')") &&
      view.includes('!countersLoadedRef.current'),
    'CompanySettingsView.tsx must keep lazy invoiceCounters fetch strictly on invoice/preview'
  );
  assert.ok(view.includes('onDirtyTabsChange'), 'CompanySettingsView.tsx must report dirty module slugs to Sidebar/App');
  assert.ok(view.includes('actionsRef'), 'CompanySettingsView.tsx must expose saveAll/discardAll via actionsRef');
  assert.ok(view.includes('activeSection'), 'CompanySettingsView.tsx must accept controlled activeSection prop');
  assert.equal(view.includes('sticky bottom-3'), false, 'Save bar must not float/drift with sticky bottom-3');
  assert.ok(view.includes('Stationary Bottom Action Bar'), 'Save bar must stay permanently docked at the bottom');
  assert.ok(view.includes('form="company-settings-form"'), 'Save button must stay bound to company-settings-form');

  const css = read('src/index.css');
  for (const removedCss of ['.cs-nav-rail', '.cs-nav-indicator', '.cs-chip-scroll']) {
    assert.equal(css.includes(removedCss), false, `src/index.css must NOT contain removed "${removedCss}"`);
  }

  const sidebar = read('src/components/Sidebar.tsx');
  assert.ok(sidebar.includes('dirtySettingsSlugs'), 'Sidebar.tsx must render unsaved indicator dots for dirty settings items');
  assert.ok(sidebar.includes('grid-rows-[1fr]'), 'Sidebar.tsx must reuse the same accordion expand/collapse animation');
  assert.ok(sidebar.includes('sub.icon'), 'Sidebar.tsx must render custom icon for settings sub-items');

  const app = read('src/App.tsx');
  assert.ok(app.includes('parseSettingsRouteFromUrl'), 'App.tsx must parse /settings/<slug> routes on mount/popstate');
  assert.ok(app.includes('syncSettingsBrowserUrl'), 'App.tsx must sync URL when switching settings modules');
  assert.ok(app.includes('clearSettingsBrowserUrlIfActive'), 'App.tsx must clear /settings URL when leaving settings');
  assert.ok(app.includes('companySettingsActionsRef'), 'App.tsx must wire actionsRef for Save & Switch / Discard & Switch');
  assert.ok(app.includes('Save & Switch'), 'App.tsx unsaved-changes dialog must include Save & Switch');
  assert.ok(app.includes('Discard & Switch'), 'App.tsx unsaved-changes dialog must include Discard & Switch');
  assert.ok(app.includes("navigateToTab('settings', 'tracking')"), 'CustomerTrackingLinksView shortcut must navigate to settings/tracking');
  assert.ok(app.includes('dirtySettingsSlugs={companySettingsDirtySlugs}'), 'App.tsx must pass dirtySettingsSlugs to Sidebar');

  const breadcrumbs = read('src/components/Breadcrumbs.tsx');
  assert.ok(breadcrumbs.includes('getSettingsNavItemBySlug'), 'Breadcrumbs.tsx must resolve Company Settings sub-module label');

  console.log('✓ Inner nav & CSS removed; unsaved-changes guard, tracking shortcut, breadcrumbs & 0-extra-read budget verified');
}

console.log('\nALL COMPANY SETTINGS SIDEBAR VERIFICATION CHECKS PASSED (0 production calls).');
