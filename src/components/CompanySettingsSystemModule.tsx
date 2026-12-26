import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Cpu,
  Database,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Mail,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type {
  Base64CleanResult,
  LargeBlobScanReport,
  ScannableCollection,
} from '../firebase/dataUrlScanner';
import type { CompanySettings, Product, UserProfile } from '../types';
import { firebaseConfig } from '../firebase/config';
import { formatDhakaDateTime } from '../utils/dhakaDate';
import { readLocalDeviceCacheStats, type DeviceCacheStats } from '../utils/companySettingsHelpers';
import { DataHealthCheckCard } from './DataHealthCheckCard';
import { SingleRejectedProductDeleteCard } from './SingleRejectedProductDeleteCard';

export interface MigrationScanResult {
  totalProducts: number;
  productsNeedingMigration: number;
  legacyUrlCount: number;
  alreadyCloudinaryCount: number;
  candidates: Array<{ product: Product; legacyUrls: string[] }>;
}

export interface ImageUploadTestResult {
  ok: boolean;
  url?: string;
  publicId?: string;
  provider?: string;
  durationMs?: number;
  error?: string;
}

export interface CompanySettingsSystemModuleProps {
  user: UserProfile | null;
  isSuperAdmin: boolean;
  canManageLegacyMigration: boolean;
  companySettings: CompanySettings | null;
  // ImageKit live upload test (manual click only)
  testingImageHosting: boolean;
  testUploadResult: ImageUploadTestResult | null;
  onTestImageUpload: () => void;
  // Legacy product image hosts dry-run scan (manual click only)
  scanningMigration: boolean;
  migrationScan: MigrationScanResult | null;
  onScanLegacyProductImages: () => void;
  // Bounded large doc / base64 scanner (manual click only)
  scannableCollections: ReadonlyArray<ScannableCollection>;
  maxLargeDocScanLimit: number;
  scanCollectionChoice: ScannableCollection | 'ALL_PRIMARY';
  onChangeScanCollectionChoice: (val: ScannableCollection | 'ALL_PRIMARY') => void;
  scanMaxDocs: number;
  onChangeScanMaxDocs: (val: number) => void;
  scanConfirmed: boolean;
  onChangeScanConfirmed: (val: boolean) => void;
  largeDocScanPlan: {
    estimatedReads: number;
    collections: string[];
    confirmationText: string;
  };
  runningLargeDocScan: boolean;
  onRunLargeDocDryRunScan: () => void;
  largeDocReport: LargeBlobScanReport | null;
  cleanConfirmed: boolean;
  onChangeCleanConfirmed: (val: boolean) => void;
  cleaningBase64: boolean;
  onCleanScannedBase64: () => void;
  cleanBase64Result: Base64CleanResult | null;
}

export const CompanySettingsSystemModule: React.FC<CompanySettingsSystemModuleProps> = ({
  user,
  isSuperAdmin,
  canManageLegacyMigration,
  companySettings,
  testingImageHosting,
  testUploadResult,
  onTestImageUpload,
  scanningMigration,
  migrationScan,
  onScanLegacyProductImages,
  scannableCollections,
  maxLargeDocScanLimit,
  scanCollectionChoice,
  onChangeScanCollectionChoice,
  scanMaxDocs,
  onChangeScanMaxDocs,
  scanConfirmed,
  onChangeScanConfirmed,
  largeDocScanPlan,
  runningLargeDocScan,
  onRunLargeDocDryRunScan,
  largeDocReport,
  cleanConfirmed,
  onChangeCleanConfirmed,
  cleaningBase64,
  onCleanScannedBase64,
  cleanBase64Result,
}) => {
  // All remote status checks run strictly on explicit button click (0 network calls on mount/open)
  const [checkingVersion, setCheckingVersion] = useState(false);
  const [versionInfo, setVersionInfo] = useState<{
    buildId?: string;
    builtAt?: string;
    error?: string;
  } | null>(null);

  const [checkingSmtp, setCheckingSmtp] = useState(false);
  const [smtpStatus, setSmtpStatus] = useState<{
    checked: boolean;
    configured?: boolean;
    error?: string;
  } | null>(null);

  const [checkingImageKitStatus, setCheckingImageKitStatus] = useState(false);
  const [imageKitStatus, setImageKitStatus] = useState<{
    checked: boolean;
    configured?: boolean;
    hasPublicKey?: boolean;
    hasUrlEndpoint?: boolean;
    error?: string;
  } | null>(null);

  const [cacheStats, setCacheStats] = useState<DeviceCacheStats>(() =>
    readLocalDeviceCacheStats()
  );

  const handleCheckVersion = async () => {
    if (checkingVersion) return;
    setCheckingVersion(true);
    try {
      const res = await fetch('/version.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { buildId?: string; builtAt?: string };
      setVersionInfo({
        buildId: data.buildId || 'Unknown',
        builtAt: data.builtAt || undefined,
      });
    } catch (err: any) {
      setVersionInfo({ error: err?.message || 'Could not load version.json' });
    } finally {
      setCheckingVersion(false);
    }
  };

  const handleCheckSmtpStatus = async () => {
    if (checkingSmtp) return;
    setCheckingSmtp(true);
    try {
      const res = await fetch('/api/email/status', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setSmtpStatus({
        checked: true,
        configured: Boolean(data.smtpConfigured),
      });
    } catch (err: any) {
      setSmtpStatus({
        checked: true,
        error: err?.message || 'Could not verify SMTP status.',
      });
    } finally {
      setCheckingSmtp(false);
    }
  };

  const handleCheckImageKitStatus = async () => {
    if (checkingImageKitStatus) return;
    setCheckingImageKitStatus(true);
    try {
      const res = await fetch('/api/imagekit-auth?mode=status', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      setImageKitStatus({
        checked: true,
        configured: Boolean(data.configured),
        hasPublicKey: Boolean(data.hasPublicKey),
        hasUrlEndpoint: Boolean(data.hasUrlEndpoint),
      });
    } catch (err: any) {
      setImageKitStatus({
        checked: true,
        error: err?.message || 'Could not verify ImageKit status.',
      });
    } finally {
      setCheckingImageKitStatus(false);
    }
  };

  const remoteEpoch = typeof companySettings?.dataEpoch === 'number' ? companySettings.dataEpoch : 0;

  return (
    <div className="space-y-4 cs-module-enter">
      {/* 9A. READ-ONLY SYSTEM INFO & DEVICE CACHE DIAGNOSTICS */}
      <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="cs-module-header flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
              style={{
                backgroundColor: 'var(--color-surface-card-hover)',
                borderColor: 'var(--color-border-subtle)',
                color: 'var(--color-gold-accent)',
              }}
            >
              <Cpu size={17} />
            </div>
            <div className="min-w-0">
              <span
                className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                style={{ color: 'var(--color-gold-accent)' }}
              >
                SECTION 9 • SYSTEM &amp; INTEGRATIONS
              </span>
              <h3 className="text-sm font-black mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                System Environment &amp; Device Cache Status
              </h3>
              <p className="cs-help mt-0.5">
                Read-only project diagnostics and local cache inspection. Remote checks run only when clicked.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleCheckVersion()}
            disabled={checkingVersion}
            className="cs-btn-secondary shrink-0"
          >
            {checkingVersion ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            <span>{checkingVersion ? 'Checking...' : 'Check Build Version'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="cs-sub-surface rounded-xl p-3 space-y-1">
            <span className="cs-label mb-0">Firebase Project</span>
            <span className="font-mono font-bold block truncate" style={{ color: 'var(--color-text-primary)' }}>
              {firebaseConfig.projectId || 'Not configured'}
            </span>
          </div>

          <div className="cs-sub-surface rounded-xl p-3 space-y-1">
            <span className="cs-label mb-0">Server Data Epoch</span>
            <span
              className="font-mono font-black text-base tabular-nums block"
              style={{ color: 'var(--color-text-primary)' }}
            >
              {remoteEpoch}
            </span>
            {companySettings?.dataEpochAt && (
              <span className="text-[10px] block tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
                {formatDhakaDateTime(companySettings.dataEpochAt)}
              </span>
            )}
          </div>

          <div className="cs-sub-surface rounded-xl p-3 space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="cs-label mb-0">Device Cache</span>
              <button
                type="button"
                onClick={() => setCacheStats(readLocalDeviceCacheStats())}
                className="text-[10px] font-bold hover:underline cursor-pointer"
                style={{ color: 'var(--color-gold-accent)' }}
              >
                Refresh
              </button>
            </div>
            <span className="font-mono font-bold tabular-nums block" style={{ color: 'var(--color-text-primary)' }}>
              {cacheStats.cacheKeyCount} keys ({(cacheStats.totalBytes / 1024).toFixed(1)} KB)
            </span>
            <span className="text-[10px] tabular-nums block" style={{ color: 'var(--color-text-muted)' }}>
              Device Epoch: {cacheStats.localEpoch ?? '—'}
            </span>
          </div>

          <div className="cs-sub-surface rounded-xl p-3 space-y-1">
            <span className="cs-label mb-0">App Build Version</span>
            {versionInfo ? (
              versionInfo.error ? (
                <span className="text-[11px] font-semibold block" style={{ color: 'var(--color-danger-text)' }}>
                  {versionInfo.error}
                </span>
              ) : (
                <>
                  <span className="font-mono font-bold block truncate" style={{ color: 'var(--color-text-primary)' }}>
                    {versionInfo.buildId}
                  </span>
                  {versionInfo.builtAt && (
                    <span className="text-[10px] block tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
                      {formatDhakaDateTime(new Date(versionInfo.builtAt).getTime())}
                    </span>
                  )}
                </>
              )
            ) : (
              <span className="cs-help">Click &ldquo;Check Build Version&rdquo;</span>
            )}
          </div>
        </div>
      </div>

      {/* 9B. SERVER INTEGRATIONS STATUS (SMTP EMAIL & IMAGEKIT — ON-DEMAND CHECK ONLY) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span
                className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                style={{ color: 'var(--color-gold-accent)' }}
              >
                EMAIL GATEWAY
              </span>
              <h4 className="text-sm font-black flex items-center gap-2 mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                <Mail size={15} style={{ color: 'var(--color-gold-accent)' }} />
                SMTP Mail Service (OTP &amp; Welcome)
              </h4>
            </div>
            <button
              type="button"
              onClick={() => void handleCheckSmtpStatus()}
              disabled={checkingSmtp}
              className="cs-btn-secondary shrink-0"
            >
              {checkingSmtp ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              <span>Check SMTP</span>
            </button>
          </div>
          <p className="cs-help leading-relaxed">
            Login verification OTP and staff welcome emails run via server-side SMTP endpoints (<code className="font-mono">/api/email/send-otp</code>, <code className="font-mono">/api/email/send-welcome</code>). No secrets are exposed to the browser.
          </p>
          {smtpStatus?.checked && (
            <div
              className="p-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2"
              style={
                smtpStatus.error
                  ? {
                      backgroundColor: 'var(--color-danger-bg)',
                      borderColor: 'var(--color-danger-border)',
                      color: 'var(--color-danger-text)',
                    }
                  : smtpStatus.configured
                    ? {
                        backgroundColor: 'var(--color-success-bg)',
                        borderColor: 'var(--color-success-border)',
                        color: 'var(--color-success-text)',
                      }
                    : {
                        backgroundColor: 'var(--color-warning-bg)',
                        borderColor: 'var(--color-warning-border)',
                        color: 'var(--color-warning-text)',
                      }
              }
            >
              {smtpStatus.error || !smtpStatus.configured ? (
                <AlertCircle size={14} className="shrink-0" />
              ) : (
                <CheckCircle2 size={14} className="shrink-0" />
              )}
              <span>
                {smtpStatus.error
                  ? smtpStatus.error
                  : smtpStatus.configured
                    ? 'SMTP server credentials configured'
                    : 'SMTP credentials not configured on server'}
              </span>
            </div>
          )}
        </div>

        <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span
                className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                style={{ color: 'var(--color-gold-accent)' }}
              >
                MEDIA STORAGE
              </span>
              <h4 className="text-sm font-black flex items-center gap-2 mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                <Cloud size={15} style={{ color: 'var(--color-gold-accent)' }} />
                ImageKit Signed Upload Auth
              </h4>
            </div>
            <button
              type="button"
              onClick={() => void handleCheckImageKitStatus()}
              disabled={checkingImageKitStatus}
              className="cs-btn-secondary shrink-0"
            >
              {checkingImageKitStatus ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              <span>Check Status</span>
            </button>
          </div>
          <p className="cs-help leading-relaxed">
            New image uploads compress client-side (WebP) and upload via short-lived signed auth from <code className="font-mono">/api/imagekit-auth</code>. Private keys stay strictly on the server.
          </p>
          {imageKitStatus?.checked && (
            <div
              className="p-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2"
              style={
                imageKitStatus.error
                  ? {
                      backgroundColor: 'var(--color-danger-bg)',
                      borderColor: 'var(--color-danger-border)',
                      color: 'var(--color-danger-text)',
                    }
                  : imageKitStatus.configured
                    ? {
                        backgroundColor: 'var(--color-success-bg)',
                        borderColor: 'var(--color-success-border)',
                        color: 'var(--color-success-text)',
                      }
                    : {
                        backgroundColor: 'var(--color-warning-bg)',
                        borderColor: 'var(--color-warning-border)',
                        color: 'var(--color-warning-text)',
                      }
              }
            >
              {imageKitStatus.error || !imageKitStatus.configured ? (
                <AlertCircle size={14} className="shrink-0" />
              ) : (
                <CheckCircle2 size={14} className="shrink-0" />
              )}
              <span>
                {imageKitStatus.error
                  ? imageKitStatus.error
                  : imageKitStatus.configured
                    ? 'ImageKit server credentials configured'
                    : 'ImageKit server environment variables missing'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* 9C. TEST IMAGEKIT UPLOAD */}
      <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-black flex items-center gap-1.5 uppercase tracking-wider" style={{ color: 'var(--color-text-primary)' }}>
              <ImageIcon size={14} style={{ color: 'var(--color-gold-accent)' }} />
              Live ImageKit Upload Test
            </h4>
            <p className="cs-help mt-0.5">
              Uploads a 16x16 PNG test image via <code className="font-mono">/api/imagekit-auth</code> to verify end-to-end delivery.
            </p>
          </div>
          {isSuperAdmin && (
            <button
              type="button"
              onClick={onTestImageUpload}
              disabled={testingImageHosting}
              className="cs-btn-primary shrink-0"
            >
              {testingImageHosting ? <Loader2 size={13} className="animate-spin" /> : <ImageIcon size={13} />}
              <span>{testingImageHosting ? 'Testing Upload...' : 'Test ImageKit Upload'}</span>
            </button>
          )}
        </div>

        {testUploadResult && (
          <div
            className="p-3 rounded-xl border text-xs space-y-1"
            style={
              testUploadResult.ok
                ? {
                    backgroundColor: 'var(--color-success-bg)',
                    borderColor: 'var(--color-success-border)',
                    color: 'var(--color-success-text)',
                  }
                : {
                    backgroundColor: 'var(--color-danger-bg)',
                    borderColor: 'var(--color-danger-border)',
                    color: 'var(--color-danger-text)',
                  }
            }
          >
            <div className="flex items-center justify-between gap-2 font-bold">
              <span className="inline-flex items-center gap-1.5">
                {testUploadResult.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                {testUploadResult.ok
                  ? `Test upload succeeded via ${testUploadResult.provider} (${testUploadResult.durationMs ?? 0}ms)`
                  : `Test upload failed (${testUploadResult.provider})`}
              </span>
            </div>
            {testUploadResult.url && (
              <div className="text-[11px] font-mono break-all flex items-center gap-1.5">
                <a
                  href={testUploadResult.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline inline-flex items-center gap-1"
                >
                  {testUploadResult.url}
                  <ExternalLink size={11} />
                </a>
              </div>
            )}
            {testUploadResult.publicId && (
              <div className="text-[11px] font-mono opacity-85">
                public_id: {testUploadResult.publicId}
              </div>
            )}
            {testUploadResult.error && (
              <div className="text-[11px] font-mono break-words">{testUploadResult.error}</div>
            )}
          </div>
        )}
      </div>

      {/* 9D. ADMIN READ-ONLY AUDIT: LEGACY PRODUCT IMAGE HOSTS */}
      {canManageLegacyMigration && (
        <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="cs-module-header flex flex-wrap items-start justify-between gap-2">
            <div>
              <span
                className="text-[10px] font-mono font-bold uppercase tracking-widest block"
                style={{ color: 'var(--color-gold-accent)' }}
              >
                LEGACY MEDIA AUDIT
              </span>
              <h4 className="text-sm font-black flex items-center gap-2 mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                <Database size={16} style={{ color: 'var(--color-gold-accent)' }} />
                Inspect Existing Product Image Hosts
              </h4>
              <p className="cs-help mt-0.5">
                Read-only scan of product photos stored on legacy hosts. Existing Cloudinary and Firebase Storage images remain unchanged.
              </p>
            </div>
            <button
              type="button"
              onClick={onScanLegacyProductImages}
              disabled={scanningMigration}
              className="cs-btn-secondary shrink-0"
            >
              {scanningMigration ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>{scanningMigration ? 'Scanning...' : 'Dry-Run Scan'}</span>
            </button>
          </div>

          {migrationScan && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="cs-sub-surface rounded-xl p-3">
                <span className="cs-label mb-0.5">Total Products</span>
                <span className="font-mono font-black text-base tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                  {migrationScan.totalProducts}
                </span>
              </div>
              <div
                className="p-3 rounded-xl border"
                style={{
                  backgroundColor: 'var(--color-warning-bg)',
                  borderColor: 'var(--color-warning-border)',
                  color: 'var(--color-warning-text)',
                }}
              >
                <span className="text-[10px] font-bold uppercase block">Other HTTPS Hosts</span>
                <span className="font-mono font-black text-base tabular-nums">
                  {migrationScan.productsNeedingMigration}
                </span>
              </div>
              <div className="cs-sub-surface rounded-xl p-3">
                <span className="cs-label mb-0.5">Legacy HTTPS URLs</span>
                <span className="font-mono font-black text-base tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                  {migrationScan.legacyUrlCount}
                </span>
              </div>
              <div
                className="p-3 rounded-xl border"
                style={{
                  backgroundColor: 'var(--color-success-bg)',
                  borderColor: 'var(--color-success-border)',
                  color: 'var(--color-success-text)',
                }}
              >
                <span className="text-[10px] font-bold uppercase block">ImageKit / Cloudinary</span>
                <span className="font-mono font-black text-base tabular-nums">
                  {migrationScan.alreadyCloudinaryCount}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 9E. SUPER ADMIN BOUNDED DRY-RUN LARGE DOC / BASE64 SCANNER */}
      {isSuperAdmin && (
        <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="cs-module-header">
            <span
              className="text-[10px] font-mono font-bold uppercase tracking-widest block"
              style={{ color: 'var(--color-gold-accent)' }}
            >
              STORAGE DIAGNOSTICS
            </span>
            <h4 className="text-sm font-black flex items-center gap-2 mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
              <ShieldCheck size={16} style={{ color: 'var(--color-gold-accent)' }} />
              Bounded Large Document &amp; Base64 Scanner (Dry-Run First)
            </h4>
            <p className="cs-help mt-0.5">
              Inspect up to {maxLargeDocScanLimit} Firestore documents per manual run for legacy <code className="font-mono">data:image/</code> blobs or oversized payloads without auto-migrating or deleting documents.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="cs-label" htmlFor="cs-scan-collection">Target Collection Scope</label>
              <select
                id="cs-scan-collection"
                value={scanCollectionChoice}
                onChange={(e) => {
                  onChangeScanCollectionChoice(e.target.value as ScannableCollection | 'ALL_PRIMARY');
                  onChangeScanConfirmed(false);
                }}
                className="cs-input font-semibold"
              >
                <option value="ALL_PRIMARY">All Primary Collections (Distributed &lt;= 50 reads)</option>
                {scannableCollections.map((colName) => (
                  <option key={colName} value={colName}>
                    {colName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="cs-label" htmlFor="cs-scan-max">
                Max Documents Per Run (Hard Cap: {maxLargeDocScanLimit})
              </label>
              <input
                id="cs-scan-max"
                type="number"
                min={1}
                max={maxLargeDocScanLimit}
                value={scanMaxDocs}
                onChange={(e) => {
                  const val = Math.min(maxLargeDocScanLimit, Math.max(1, Number(e.target.value) || 1));
                  onChangeScanMaxDocs(val);
                  onChangeScanConfirmed(false);
                }}
                className="cs-input font-mono font-bold"
              />
            </div>
          </div>

          <div
            className="p-3.5 rounded-xl border text-xs space-y-2.5"
            style={{
              backgroundColor: 'var(--color-warning-bg)',
              borderColor: 'var(--color-warning-border)',
              color: 'var(--color-warning-text)',
            }}
          >
            <div className="font-bold">{largeDocScanPlan.confirmationText}</div>
            <label className="flex items-start gap-2 cursor-pointer text-[11px]">
              <input
                type="checkbox"
                checked={scanConfirmed}
                onChange={(e) => onChangeScanConfirmed(e.target.checked)}
                className="mt-0.5 rounded"
                style={{ accentColor: 'var(--color-gold-accent)' }}
              />
              <span>
                Confirm manual dry-run read of up to {largeDocScanPlan.estimatedReads} documents across {largeDocScanPlan.collections.join(', ')}.
              </span>
            </label>
            <button
              type="button"
              onClick={onRunLargeDocDryRunScan}
              disabled={!scanConfirmed || runningLargeDocScan}
              className="cs-btn-primary"
            >
              {runningLargeDocScan ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>{runningLargeDocScan ? 'Scanning...' : 'Run Dry-Run Scan'}</span>
            </button>
          </div>

          {largeDocReport && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="cs-sub-surface p-2.5 rounded-xl">
                  <span className="cs-label mb-0.5">Docs Scanned</span>
                  <span className="font-mono font-black text-base tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                    {largeDocReport.scannedDocs}
                  </span>
                </div>
                <div className="cs-sub-surface p-2.5 rounded-xl">
                  <span className="cs-label mb-0.5">Flagged Docs</span>
                  <span className="font-mono font-black text-base tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                    {largeDocReport.flaggedDocs}
                  </span>
                </div>
                <div
                  className="p-2.5 rounded-xl border"
                  style={{
                    backgroundColor: 'var(--color-danger-bg)',
                    borderColor: 'var(--color-danger-border)',
                    color: 'var(--color-danger-text)',
                  }}
                >
                  <span className="text-[10px] font-bold uppercase block">With Base64/Data URL</span>
                  <span className="font-mono font-black text-base tabular-nums">
                    {largeDocReport.dataUrlDocCount}
                  </span>
                </div>
                <div
                  className="p-2.5 rounded-xl border"
                  style={{
                    backgroundColor: 'var(--color-warning-bg)',
                    borderColor: 'var(--color-warning-border)',
                    color: 'var(--color-warning-text)',
                  }}
                >
                  <span className="text-[10px] font-bold uppercase block">Over 50 KB</span>
                  <span className="font-mono font-black text-base tabular-nums">
                    {largeDocReport.oversizedDocCount}
                  </span>
                </div>
              </div>

              {largeDocReport.findings.length > 0 ? (
                <div
                  className="max-h-52 overflow-y-auto border rounded-xl divide-y text-xs"
                  style={{ borderColor: 'var(--color-border-primary)' }}
                >
                  {largeDocReport.findings.map((f) => (
                    <div
                      key={`${f.collection}_${f.docId}`}
                      className="p-2.5 flex flex-wrap items-center justify-between gap-2"
                      style={{ borderColor: 'var(--color-border-subtle)' }}
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-bold truncate" style={{ color: 'var(--color-text-primary)' }}>
                          {f.collection}/{f.docId} ({f.docLabel})
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
                          {f.dataUrlFields.length > 0 && (
                            <span className="font-semibold mr-2" style={{ color: 'var(--color-danger-text)' }}>
                              Base64 fields: {f.dataUrlFields.map((d) => d.path).join(', ')}
                            </span>
                          )}
                          {f.largeStringFields.length > 0 && (
                            <span className="mr-2">
                              Large fields: {f.largeStringFields.map((s) => `${s.path} (${Math.round(s.bytes / 1024)} KB)`).join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="font-mono text-[11px] font-bold tabular-nums" style={{ color: 'var(--color-text-secondary)' }}>
                        {(f.estimatedBytes / 1024).toFixed(1)} KB
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  className="p-3 rounded-xl border text-xs font-semibold"
                  style={{
                    backgroundColor: 'var(--color-success-bg)',
                    borderColor: 'var(--color-success-border)',
                    color: 'var(--color-success-text)',
                  }}
                >
                  No base64/data URLs or oversized (&gt; 16 KB string / &gt; 50 KB doc) payloads found in these {largeDocReport.scannedDocs} scanned documents.
                </div>
              )}

              {largeDocReport.dataUrlDocCount > 0 && (
                <div
                  className="p-3 rounded-xl border space-y-2 text-xs"
                  style={{
                    backgroundColor: 'var(--color-danger-bg)',
                    borderColor: 'var(--color-danger-border)',
                    color: 'var(--color-danger-text)',
                  }}
                >
                  <label className="flex items-start gap-2 cursor-pointer text-[11px]">
                    <input
                      type="checkbox"
                      checked={cleanConfirmed}
                      onChange={(e) => onChangeCleanConfirmed(e.target.checked)}
                      className="mt-0.5 rounded"
                      style={{ accentColor: 'var(--color-danger-text)' }}
                    />
                    <span>
                      Manually strip found <code className="font-mono">data:</code> strings from these {largeDocReport.dataUrlDocCount} document(s).
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={onCleanScannedBase64}
                    disabled={!cleanConfirmed || cleaningBase64}
                    className="cs-btn-danger"
                  >
                    {cleaningBase64 && <Loader2 size={13} className="animate-spin" />}
                    <span>{cleaningBase64 ? 'Cleaning...' : 'Clean Found Base64 Fields'}</span>
                  </button>
                </div>
              )}

              {cleanBase64Result && cleanBase64Result.errors.length > 0 && (
                <div className="text-[11px] font-mono space-y-0.5" style={{ color: 'var(--color-danger-text)' }}>
                  {cleanBase64Result.errors.map((err, i) => (
                    <div key={i}>{err}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 9F. SUPER ADMIN READ-ONLY DATA HEALTH CHECK (<= 400 READS, 0 WRITES) */}
      {isSuperAdmin && <DataHealthCheckCard user={user} />}

      {/* 9G. SUPER ADMIN ONE-TIME REJECTED PRODUCT CLEANUP (HARDCODED ID) */}
      {isSuperAdmin && <SingleRejectedProductDeleteCard user={user} />}
    </div>
  );
};
