import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCompanySettingsSnapshot,
  computeBackupFreshness,
  getDirtyTabs,
} from '../src/utils/companySettingsHelpers';
import { filterExportRowsByDateAndBrand } from '../src/utils/excelExport';

const root = process.cwd();
const read = (relPath: string) => fs.readFileSync(path.join(root, relPath), 'utf8');

// 1. getDirtyTabs accuracy
{
  const base = buildCompanySettingsSnapshot(null, [
    {
      id: 'sb1',
      name: 'Brand Alpha',
      shortCode: 'ALP',
      invoicePrefix: 'ALP-INV',
      active: true,
      isSellingBrand: true,
      accentColor: '#0F766E',
      createdAt: 0,
      updatedAt: 0,
    },
  ]);

  assert.equal(getDirtyTabs(base, base, false).size, 0, 'identical snapshots must have zero dirty tabs');

  assert.deepEqual(
    Array.from(getDirtyTabs(base, base, true)),
    ['main'],
    'pending logo must mark main dirty'
  );

  assert.deepEqual(
    Array.from(getDirtyTabs(base, { ...base, companyName: 'New HQ Name' })),
    ['main'],
    'companyName change must mark only main dirty'
  );

  assert.deepEqual(
    Array.from(getDirtyTabs(base, { ...base, brandPrefixes: { ALP: 'ALP-X' } })),
    ['invoice'],
    'brand prefix change must mark only invoice dirty'
  );

  assert.deepEqual(
    Array.from(getDirtyTabs(base, { ...base, lowStockThreshold: 99 })),
    ['inventory'],
    'lowStockThreshold change must mark only inventory dirty'
  );

  assert.deepEqual(
    Array.from(getDirtyTabs(base, { ...base, publicAppUrl: 'https://track.example.com' })),
    ['tracking'],
    'publicAppUrl change must mark only tracking dirty'
  );

  assert.deepEqual(
    Array.from(getDirtyTabs(base, { ...base, currencySymbol: 'BDT' })),
    ['general'],
    'currencySymbol change must mark only general dirty'
  );

  const multi = getDirtyTabs(base, {
    ...base,
    phone: '01999999999',
    invoiceTerms: 'Updated terms',
    showMaskedPhoneOnTracking: !base.showMaskedPhoneOnTracking,
  });
  assert.deepEqual(
    Array.from(multi).sort(),
    ['invoice', 'main', 'tracking'],
    'multiple edits must mark exactly the affected tabs'
  );
}

// 2. computeBackupFreshness thresholds
{
  const now = Date.parse('2026-12-24T12:00:00+06:00');
  const dayMs = 86_400_000;

  assert.equal(computeBackupFreshness(null, now).level, 'danger');
  assert.equal(computeBackupFreshness(undefined, now).level, 'danger');
  assert.equal(computeBackupFreshness(0, now).level, 'danger');
  assert.equal(computeBackupFreshness(now - 31 * dayMs, now).level, 'danger');
  assert.equal(computeBackupFreshness(now - 30 * dayMs, now).level, 'warning');
  assert.equal(computeBackupFreshness(now - 8 * dayMs, now).level, 'warning');
  assert.equal(computeBackupFreshness(now - 7 * dayMs, now).level, 'fresh');
  assert.equal(computeBackupFreshness(now - 2 * dayMs, now).level, 'fresh');
  assert.equal(computeBackupFreshness(now, now).level, 'fresh');
  assert.equal(computeBackupFreshness(now, now).label, 'Backed up today');
}

// 3. filterExportRowsByDateAndBrand (client-side Asia/Dhaka +06:00 bounds & brand filter)
{
  const rows = [
    { id: '1', subBrand: 'ALP', createdAt: Date.parse('2026-12-20T23:50:00+06:00') },
    { id: '2', subBrand: 'BET', createdAt: Date.parse('2026-12-21T00:05:00+06:00') },
    { id: '3', subBrandId: 'ALP', createdAt: Date.parse('2026-12-22T18:00:00+06:00') },
    { id: '4', subBrand: 'GAM', createdAt: Date.parse('2026-12-23T00:01:00+06:00') },
  ];

  assert.equal(filterExportRowsByDateAndBrand(rows, (r) => r.createdAt).length, 4);
  assert.equal(
    filterExportRowsByDateAndBrand(rows, (r) => r.createdAt, { subBrand: 'ALL' }).length,
    4
  );
  assert.deepEqual(
    filterExportRowsByDateAndBrand(rows, (r) => r.createdAt, {
      dateFrom: '2026-12-21',
      dateTo: '2026-12-22',
    }).map((r) => r.id),
    ['2', '3']
  );
  assert.deepEqual(
    filterExportRowsByDateAndBrand(rows, (r) => r.createdAt, {
      subBrand: 'alp',
    }).map((r) => r.id),
    ['1', '3']
  );
  assert.deepEqual(
    filterExportRowsByDateAndBrand(rows, (r) => r.createdAt, {
      dateFrom: '2026-12-21',
      dateTo: '2026-12-22',
      subBrand: 'ALP',
    }).map((r) => r.id),
    ['3']
  );
}

// 4. Static checks on CSS glass UI, compositor animations, reduced-motion, tokens & guards
{
  const css = read('src/index.css');
  for (const selector of [
    '.cs-glass-panel',
    '.cs-glass-card',
    '.cs-toggle-track',
    '.cs-progress-bar',
    'prefers-reduced-motion: reduce',
  ]) {
    assert.ok(css.includes(selector), `src/index.css must include ${selector}`);
  }
  for (const removedSelector of ['.cs-nav-rail', '.cs-nav-indicator', '.cs-chip-scroll']) {
    assert.ok(!css.includes(removedSelector), `src/index.css must remove obsolete ${removedSelector}`);
  }

  const systemModule = read('src/components/CompanySettingsSystemModule.tsx');
  assert.ok(!systemModule.includes('useEffect('), 'CompanySettingsSystemModule must have zero useEffect calls');

  const noHexFiles = [
    'src/components/CompanySettingsBackupModule.tsx',
    'src/components/CompanySettingsGeneralModule.tsx',
    'src/components/CompanySettingsSystemModule.tsx',
    'src/components/FieldHealthScannerCard.tsx',
  ];
  for (const relPath of noHexFiles) {
    const src = read(relPath);
    const hexMatch = src.match(/#[0-9a-fA-F]{3,8}\b/);
    assert.equal(hexMatch, null, `${relPath} must not contain hardcoded hex colors (found ${hexMatch?.[0]})`);
  }

  const view = read('src/components/CompanySettingsView.tsx');
  for (const guard of [
    'onDirtyTabsChange',
    'saveSuccessPulse',
    'const canDelete = !isOnlyActive && isSuperAdmin',
    "(activeTab === 'invoice' || activeTab === 'preview')",
    '!countersLoadedRef.current',
    'Export Config',
    'সব পরিবর্তন সংরক্ষিত',
    'টি অসংরক্ষিত পরিবর্তন',
  ]) {
    assert.ok(view.includes(guard), `CompanySettingsView.tsx must include ${guard}`);
  }
  assert.ok(
    read('src/components/Sidebar.tsx').includes('dirtySettingsSlugs.includes'),
    'Sidebar.tsx must check dirtySettingsSlugs.includes for unsaved dots'
  );
  for (const removedGuard of ['cs-nav-rail', 'cs-chip-scroll', 'cs-nav-indicator']) {
    assert.ok(!view.includes(removedGuard), `CompanySettingsView.tsx must remove obsolete ${removedGuard}`);
  }
  assert.ok(!view.includes('countSubBrandReferences'), 'CompanySettingsView must not call countSubBrandReferences');
  assert.ok(!view.includes('refCountsMap'), 'CompanySettingsView must not reference refCountsMap');
  assert.ok(!view.includes('Save & Publish All Settings'), 'CompanySettingsView must not use legacy save label');

  const backup = read('src/components/CompanySettingsBackupModule.tsx');
  for (const label of [
    'computeBackupFreshness',
    'cs-progress-bar',
    'last_backup_ts',
    'Export Everything',
    'Force all devices to clear cache',
    'CSV',
    'XLSX',
  ]) {
    const found = backup.includes(label) || (label === 'last_backup_ts' && read('src/App.tsx').includes(label));
    assert.ok(found, `Backup module / App must include ${label}`);
  }
}

console.log('ALL Company Settings Part 2 checks PASSED');
