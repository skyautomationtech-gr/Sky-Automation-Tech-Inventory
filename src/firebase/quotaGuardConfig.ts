import { useEffect, useState } from 'react';
import { getLowDataMode, setLowDataModeLocal, useLowDataMode } from './lowDataMode';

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
    description: '5-minute presence heartbeats, server clock probe writes, and stale session sweeps.',
  },
  {
    key: 'notifications',
    label: 'Notifications Live Listeners',
    description: 'Real-time notifications & pre-order alert listeners and daily reminder sync.',
  },
  {
    key: 'catalogListener',
    label: 'Catalog & Sub-Brand Background Sync',
    description: 'Live products onSnapshot listener and automatic sub-brand seed check.',
  },
  {
    key: 'globalSearchIndex',
    label: 'Global Search Cloud Index',
    description: 'Multi-collection Firestore preloading when opening the Ctrl+K search palette.',
  },
  {
    key: 'attendanceReports',
    label: 'Attendance Live Presence & Auto Cleanup',
    description: 'Live working presence listener, automatic old-record cleanup, and presence sweeps.',
  },
  {
    key: 'preOrderStats',
    label: 'Pre-Order Stats & Reminder Sync',
    description: 'Pre-order stats counter reads, chart scans, and daily reminder generation.',
  },
  {
    key: 'financeIntegrityCheck',
    label: 'Finance Balance Integrity Scanner (Manual)',
    description: 'Manual bounded ledger integrity audit across date ranges (OFF by default to protect quota).',
  },
  {
    key: 'financeBackfillScan',
    label: 'Finance Sales & Advance Backfill Scanner (Manual)',
    description: 'Manual date-bounded scan of orders, invoices, and pre-orders for missing postings (OFF by default).',
  },
  {
    key: 'financeSummaryRebuild',
    label: 'Finance Summary Recompute / Rebuild (Manual)',
    description: 'Manual bounded rebuild of fin_summary rollups from ledger history (OFF by default).',
  },
];

export interface QuotaGuardConfig {
  safeMode: boolean;
  safeModeUrlForced: boolean;
  killSwitches: KillSwitchesMap;
}

const STORAGE_KEY = 'sat_quota_guard_config_v1';
const URL_SAFE_SESSION_KEY = 'sat_quota_guard_url_safe';

const DEFAULT_KILL_SWITCHES: KillSwitchesMap = {
  heartbeat: true,
  notifications: true,
  catalogListener: true,
  globalSearchIndex: true,
  attendanceReports: true,
  preOrderStats: true,
  financeIntegrityCheck: false,
  financeBackfillScan: false,
  financeSummaryRebuild: false,
};

const ALL_DISABLED_KILL_SWITCHES: KillSwitchesMap = {
  heartbeat: false,
  notifications: false,
  catalogListener: false,
  globalSearchIndex: false,
  attendanceReports: false,
  preOrderStats: false,
  financeIntegrityCheck: false,
  financeBackfillScan: false,
  financeSummaryRebuild: false,
};

const subscribers = new Set<() => void>();

function detectUrlSafeParam(): '1' | '0' | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const val = params.get('safe');
    if (val === '1' || val === 'true') {
      window.sessionStorage?.setItem(URL_SAFE_SESSION_KEY, '1');
      return '1';
    }
    if (val === '0' || val === 'false') {
      window.sessionStorage?.removeItem(URL_SAFE_SESSION_KEY);
      return '0';
    }
    if (window.sessionStorage?.getItem(URL_SAFE_SESSION_KEY) === '1') {
      return '1';
    }
  } catch {}
  return null;
}

function readStoredConfig(): { safeMode: boolean; killSwitches: KillSwitchesMap } {
  if (typeof window === 'undefined') {
    return { safeMode: false, killSwitches: { ...DEFAULT_KILL_SWITCHES } };
  }
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) {
      return { safeMode: false, killSwitches: { ...DEFAULT_KILL_SWITCHES } };
    }
    const parsed = JSON.parse(raw);
    const nextSwitches: KillSwitchesMap = { ...DEFAULT_KILL_SWITCHES };
    if (parsed?.killSwitches && typeof parsed.killSwitches === 'object') {
      (Object.keys(DEFAULT_KILL_SWITCHES) as BackgroundKillSwitchKey[]).forEach((k) => {
        if (typeof parsed.killSwitches[k] === 'boolean') {
          nextSwitches[k] = parsed.killSwitches[k];
        }
      });
    }
    return {
      safeMode: Boolean(parsed?.safeMode),
      killSwitches: nextSwitches,
    };
  } catch {
    return { safeMode: false, killSwitches: { ...DEFAULT_KILL_SWITCHES } };
  }
}

function writeStoredConfig(safeMode: boolean, killSwitches: KillSwitchesMap): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(
      STORAGE_KEY,
      JSON.stringify({
        safeMode: Boolean(safeMode),
        killSwitches,
        updatedAt: Date.now(),
      })
    );
  } catch {}
}

let state: QuotaGuardConfig = (() => {
  const urlFlag = detectUrlSafeParam();
  const stored = readStoredConfig();
  if (urlFlag === '0') {
    if (stored.safeMode) {
      writeStoredConfig(false, stored.killSwitches);
    }
    return {
      safeMode: false,
      safeModeUrlForced: false,
      killSwitches: stored.killSwitches,
    };
  }
  const urlForced = urlFlag === '1';
  if (urlForced) {
    setLowDataModeLocal(true);
  }
  return {
    safeMode: Boolean(stored.safeMode || urlForced),
    safeModeUrlForced: urlForced,
    killSwitches: stored.killSwitches,
  };
})();

function notify(): void {
  subscribers.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

export function getQuotaGuardConfig(): QuotaGuardConfig {
  return {
    safeMode: state.safeMode,
    safeModeUrlForced: state.safeModeUrlForced,
    killSwitches: state.safeMode ? { ...ALL_DISABLED_KILL_SWITCHES } : { ...state.killSwitches },
  };
}

export function getRawKillSwitches(): KillSwitchesMap {
  return { ...state.killSwitches };
}

export function isSafeModeActive(): boolean {
  return state.safeMode;
}

export function isLowDataModeEnabled(): boolean {
  return getLowDataMode();
}

export function isFeatureEnabled(key: BackgroundKillSwitchKey): boolean {
  if (state.safeMode) return false;
  return state.killSwitches[key] !== false;
}

export function setSafeModeEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  if (!next && state.safeModeUrlForced && typeof window !== 'undefined') {
    try {
      window.sessionStorage?.removeItem(URL_SAFE_SESSION_KEY);
    } catch {}
  }
  state = {
    ...state,
    safeMode: next,
    safeModeUrlForced: next ? state.safeModeUrlForced : false,
  };
  writeStoredConfig(state.safeMode, state.killSwitches);
  if (next) {
    setLowDataModeLocal(true);
  }
  notify();
}

export function setKillSwitchEnabled(key: BackgroundKillSwitchKey, enabled: boolean): void {
  const nextSwitches: KillSwitchesMap = {
    ...state.killSwitches,
    [key]: Boolean(enabled),
  };
  state = {
    ...state,
    killSwitches: nextSwitches,
  };
  writeStoredConfig(state.safeMode, nextSwitches);
  notify();
}

export function resetQuotaGuardConfig(): void {
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.removeItem(URL_SAFE_SESSION_KEY);
    } catch {}
  }
  state = {
    safeMode: false,
    safeModeUrlForced: false,
    killSwitches: { ...DEFAULT_KILL_SWITCHES },
  };
  writeStoredConfig(false, state.killSwitches);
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
