import { useEffect, useState } from 'react';

const LOW_DATA_MODE_STORAGE_KEY = 'sat_low_data_mode_v1';

function readStoredLowDataMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage?.getItem(LOW_DATA_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

let currentLowDataMode: boolean = readStoredLowDataMode();
const listeners = new Set<() => void>();

export function getLowDataMode(): boolean {
  return currentLowDataMode;
}

export function setLowDataModeLocal(enabled: boolean): void {
  const next = Boolean(enabled);
  if (currentLowDataMode === next) return;
  currentLowDataMode = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem(LOW_DATA_MODE_STORAGE_KEY, next ? 'true' : 'false');
    } catch {}
  }
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

export function syncLowDataModeFromSettings(lowDataMode?: boolean | null): void {
  if (typeof lowDataMode === 'boolean') {
    setLowDataModeLocal(lowDataMode);
  }
}

export function subscribeLowDataMode(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useLowDataMode(): boolean {
  const [enabled, setEnabled] = useState<boolean>(currentLowDataMode);

  useEffect(() => {
    setEnabled(currentLowDataMode);
    return subscribeLowDataMode(() => setEnabled(currentLowDataMode));
  }, []);

  return enabled;
}
