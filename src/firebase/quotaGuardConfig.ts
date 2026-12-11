import { useEffect, useState } from 'react';
import { getLowDataMode, useLowDataMode } from './lowDataMode';

export { useLowDataMode };

export type BackgroundKillSwitchKey =
  | 'heartbeat'
  | 'notifications'
  | 'catalogListener'
  | 'globalSearchIndex'
  | 'attendanceReports'
  | 'preOrderStats'
  | 'financeIntegrityCheck'
  | 'financeBackfillScan'
  | 'financeSummaryRebuild';

export type KillSwitchesMap = Record<BackgroundKillSwitchKey, boolean>;

export interface KillSwitchDescriptor {
  key: BackgroundKillSwitchKey;
  label: string;
  description: string;
}

export const KILL_SWITCH_DESCRIPTORS: KillSwitchDescriptor[] = [
  {
    key: 'heartbeat',
    label: 'Attendance Heartbeat & Clock Probe',
    description: 'Background presence heartbeats and server clock probe writes (disabled permanently).',
  },
  {
    key: 'notifications',
    label: 'Notifications Live Listeners',
    description: 'Real-time notification listeners (disabled permanently; loads on demand).',
  },
  {
    key: 'catalogListener',
    label: 'Catalog & Sub-Brand Background Sync',
    description: 'Real-time products listener (disabled permanently; uses local cache & manual refresh).',
  },
  {
    key: 'globalSearchIndex',
    label: 'Global Search Cloud Index',
    description: 'Multi-collection Firestore preloading on search open (disabled; searches local cache).',
  },
  {
    key: 'attendanceReports',
    label: 'Attendance Live Presence & Auto Cleanup',
    description: 'Live presence listener and startup stale sweeps (disabled; uses on-demand refresh).',
  },
  {
    key: 'preOrderStats',
    label: 'Pre-Order Heavy Startup Sync',
    description: 'Background reminder and chart preloads (disabled; loads only on explicit button click).',
  },
  {
    key: 'financeIntegrityCheck',
    label: 'Finance Balance Integrity Scanner (Manual)',
    description: 'Manual bounded ledger integrity audit across date ranges (only runs on user click).',
  },
  {
    key: 'financeBackfillScan',
    label: 'Finance Sales & Advance Backfill Scanner (Manual)',
    description: 'Manual date-bounded scan of orders, invoices, and pre-orders (only runs on user click).',
  },
  {
    key: 'financeSummaryRebuild',
    label: 'Finance Summary Recompute / Rebuild (Manual)',
    description: 'Manual bounded rebuild of fin_summary rollups (only runs on user click).',
  },
];

export interface QuotaGuardConfig {
  safeMode: boolean;
  safeModeUrlForced: boolean;
  killSwitches: KillSwitchesMap;
}

const DEFAULT_KILL_SWITCHES: KillSwitchesMap = {
  heartbeat: false,
  notifications: false,
  catalogListener: false,
  globalSearchIndex: false,
  attendanceReports: false,
  preOrderStats: false,
  financeIntegrityCheck: true,
  financeBackfillScan: true,
  financeSummaryRebuild: true,
};

const subscribers = new Set<() => void>();

let state: QuotaGuardConfig = {
  safeMode: false,
  safeModeUrlForced: false,
  killSwitches: { ...DEFAULT_KILL_SWITCHES },
};

// Clean up any legacy Quota Guard local/session state left in browser storage
if (typeof window !== 'undefined') {
  try {
    window.localStorage?.removeItem('sat_quota_guard_config_v1');
    window.sessionStorage?.removeItem('sat_quota_guard_url_safe');
  } catch {}
}

function notify(): void {
  subscribers.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

export function getQuotaGuardConfig(): QuotaGuardConfig {
  return {
    safeMode: false,
    safeModeUrlForced: false,
    killSwitches: { ...state.killSwitches },
  };
}

export function getRawKillSwitches(): KillSwitchesMap {
  return { ...state.killSwitches };
}

export function isSafeModeActive(): boolean {
  return false;
}

export function isLowDataModeEnabled(): boolean {
  return getLowDataMode();
}

export function isFeatureEnabled(key: BackgroundKillSwitchKey): boolean {
  return state.killSwitches[key] === true;
}

export function setSafeModeEnabled(_enabled: boolean): void {
  state = {
    ...state,
    safeMode: false,
    safeModeUrlForced: false,
  };
  notify();
}

export function setKillSwitchEnabled(key: BackgroundKillSwitchKey, enabled: boolean): void {
  state = {
    ...state,
    killSwitches: {
      ...state.killSwitches,
      [key]: Boolean(enabled),
    },
  };
  notify();
}

export function resetQuotaGuardConfig(): void {
  state = {
    safeMode: false,
    safeModeUrlForced: false,
    killSwitches: { ...DEFAULT_KILL_SWITCHES },
  };
  notify();
}

export function subscribeQuotaGuardConfig(cb: () => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}

export function useQuotaGuardConfig(): QuotaGuardConfig & {
  rawKillSwitches: KillSwitchesMap;
} {
  const [snap, setSnap] = useState<QuotaGuardConfig & { rawKillSwitches: KillSwitchesMap }>(() => ({
    ...getQuotaGuardConfig(),
    rawKillSwitches: getRawKillSwitches(),
  }));

  useEffect(() => {
    setSnap({
      ...getQuotaGuardConfig(),
      rawKillSwitches: getRawKillSwitches(),
    });
    return subscribeQuotaGuardConfig(() => {
      setSnap({
        ...getQuotaGuardConfig(),
        rawKillSwitches: getRawKillSwitches(),
      });
    });
  }, []);

  return snap;
}

export const useQuotaGuardState = useQuotaGuardConfig;
