export interface BuildVersionInfo {
  buildId?: string | null;
  version?: string | null;
  builtAt?: string | null;
}

declare const __APP_VERSION_INFO__: BuildVersionInfo | undefined;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function resolveBuildVersionString(info?: BuildVersionInfo | null): string {
  const explicitVersion = typeof info?.version === 'string' ? info.version.trim() : '';
  if (explicitVersion) {
    return explicitVersion.replace(/^v/i, '');
  }

  const builtAtRaw = typeof info?.builtAt === 'string' ? info.builtAt.trim() : '';
  if (builtAtRaw) {
    const parsed = new Date(builtAtRaw);
    if (!Number.isNaN(parsed.getTime())) {
      return `${parsed.getUTCFullYear()}.${pad2(parsed.getUTCMonth() + 1)}.${pad2(parsed.getUTCDate())}-${pad2(parsed.getUTCHours())}${pad2(parsed.getUTCMinutes())}`;
    }
  }

  const buildId = typeof info?.buildId === 'string' ? info.buildId.trim() : '';
  if (buildId) {
    const numeric = buildId.replace(/^sat_build_/, '');
    const ts = Number(numeric);
    if (Number.isFinite(ts) && ts > 0) {
      const d = new Date(ts);
      if (!Number.isNaN(d.getTime())) {
        return `${d.getUTCFullYear()}.${pad2(d.getUTCMonth() + 1)}.${pad2(d.getUTCDate())}-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`;
      }
    }
    return numeric || buildId;
  }

  return 'dev';
}

export function formatAppVersionLabel(
  appName: string = 'Stock Mate',
  info?: BuildVersionInfo | null
): string {
  const versionStr = resolveBuildVersionString(info);
  return `${appName} · v${versionStr}`;
}

export function getInjectedBuildVersionInfo(): BuildVersionInfo | null {
  try {
    if (typeof __APP_VERSION_INFO__ !== 'undefined' && __APP_VERSION_INFO__) {
      return __APP_VERSION_INFO__;
    }
  } catch {
    // Fallback when executed outside Vite (e.g. unit test runner)
  }
  return null;
}

export const APP_VERSION_LABEL = formatAppVersionLabel(
  'Stock Mate',
  getInjectedBuildVersionInfo()
);
