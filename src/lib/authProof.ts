import { auth } from '../firebase/config';

export const OTP_PROOF_STORAGE_KEY = 'sat_otp_proof';
export const OTP_PROOF_LAST_VERIFIED_KEY = 'sat_otp_proof_verified_at';
export const OTP_PROOF_LAST_RETRY_KEY = 'sat_otp_proof_retry_at';
export const OTP_PROOF_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const OTP_PROOF_RETRY_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
export const OTP_PROOF_CHECK_TIMEOUT_MS = 10_000; // 10 seconds

/**
 * Normalizes OTP input: converts Bengali (০-৯) and Arabic-Indic (٠-٩) digits
 * to ASCII (0-9), trims whitespace, removes non-digits, and keeps leading zeros.
 */
export function normalizeOtpDigits(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u09E6-\u09EF]/g, (ch) => String(ch.charCodeAt(0) - 0x09e6))
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/\D+/g, '')
    .trim();
}

export interface VerifyOtpServerResult {
  success: boolean;
  proof?: string;
  expiresAt?: number;
  code?: string;
  error?: string;
}

export type CheckProofFailureReason =
  | 'missing'
  | 'invalid_proof'
  | 'unauthorized'
  | 'rate_limited'
  | 'server_error'
  | 'misconfigured'
  | 'network'
  | 'timeout'
  | 'token_error';

export interface CheckProofServerResult {
  valid: boolean;
  uid?: string;
  expiresAt?: number;
  status?: number;
  code?: string;
  reason?: CheckProofFailureReason;
}

export type OtpProofCheckDecision = 'allow' | 'allow_degraded' | 'reject_to_otp';

function readStorageNumber(key: string): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = sessionStorage.getItem(key) || localStorage.getItem(key) || '';
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function isProofPersistedInLocalStorage(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean((localStorage.getItem(OTP_PROOF_STORAGE_KEY) || '').trim());
  } catch {
    return false;
  }
}

export function getStoredOtpProof(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (
      sessionStorage.getItem(OTP_PROOF_STORAGE_KEY) ||
      localStorage.getItem(OTP_PROOF_STORAGE_KEY) ||
      ''
    ).trim();
  } catch {
    return '';
  }
}

export function saveOtpProof(proof: string, remember: boolean = true, nowMs: number = Date.now()): void {
  if (typeof window === 'undefined' || !proof) return;
  const nowStr = String(nowMs);
  try {
    sessionStorage.setItem(OTP_PROOF_STORAGE_KEY, proof);
    sessionStorage.setItem(OTP_PROOF_LAST_VERIFIED_KEY, nowStr);
    sessionStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
  } catch {}
  try {
    if (remember) {
      localStorage.setItem(OTP_PROOF_STORAGE_KEY, proof);
      localStorage.setItem(OTP_PROOF_LAST_VERIFIED_KEY, nowStr);
      localStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
    } else {
      // Session-only: never leave a stale proof or metadata in localStorage.
      localStorage.removeItem(OTP_PROOF_STORAGE_KEY);
      localStorage.removeItem(OTP_PROOF_LAST_VERIFIED_KEY);
      localStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
    }
  } catch {}
}

export function clearOtpProof(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(OTP_PROOF_STORAGE_KEY);
    sessionStorage.removeItem(OTP_PROOF_LAST_VERIFIED_KEY);
    sessionStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
  } catch {}
  try {
    localStorage.removeItem(OTP_PROOF_STORAGE_KEY);
    localStorage.removeItem(OTP_PROOF_LAST_VERIFIED_KEY);
    localStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
  } catch {}
}

export function getOtpProofLastVerifiedAt(): number {
  return readStorageNumber(OTP_PROOF_LAST_VERIFIED_KEY);
}

export function setOtpProofLastVerifiedAt(ts: number = Date.now()): void {
  if (typeof window === 'undefined') return;
  const value = String(ts);
  try {
    sessionStorage.setItem(OTP_PROOF_LAST_VERIFIED_KEY, value);
    sessionStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
  } catch {}
  try {
    if (isProofPersistedInLocalStorage()) {
      localStorage.setItem(OTP_PROOF_LAST_VERIFIED_KEY, value);
      localStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
    } else {
      localStorage.removeItem(OTP_PROOF_LAST_VERIFIED_KEY);
      localStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
    }
  } catch {}
}

export function getOtpProofLastRetryAt(): number {
  return readStorageNumber(OTP_PROOF_LAST_RETRY_KEY);
}

export function markOtpProofRetryAttempt(ts: number = Date.now()): void {
  if (typeof window === 'undefined') return;
  const value = String(ts);
  try {
    sessionStorage.setItem(OTP_PROOF_LAST_RETRY_KEY, value);
  } catch {}
  try {
    if (isProofPersistedInLocalStorage()) {
      localStorage.setItem(OTP_PROOF_LAST_RETRY_KEY, value);
    } else {
      localStorage.removeItem(OTP_PROOF_LAST_RETRY_KEY);
    }
  } catch {}
}

export function shouldVerifyOtpProofNow(nowMs: number = Date.now()): boolean {
  const lastVerifiedAt = getOtpProofLastVerifiedAt();
  if (lastVerifiedAt <= 0 || nowMs < lastVerifiedAt) {
    return true;
  }
  return nowMs - lastVerifiedAt >= OTP_PROOF_CHECK_INTERVAL_MS;
}

export function shouldRetryOtpProofNow(nowMs: number = Date.now()): boolean {
  const lastRetryAt = getOtpProofLastRetryAt();
  if (lastRetryAt <= 0 || nowMs < lastRetryAt) {
    return true;
  }
  return nowMs - lastRetryAt >= OTP_PROOF_RETRY_COOLDOWN_MS;
}

/**
 * Decodes only the payload portion of a stored proof for OFFLINE/degraded fallback
 * checks (APK without internet or transient check-proof outage). Never used to
 * override an explicit server 401 INVALID_PROOF response.
 */
export function isOfflineOtpProofUnexpired(
  proof: string,
  expectedUid: string,
  nowMs: number = Date.now()
): boolean {
  if (!proof || !expectedUid) return false;
  const parts = proof.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  try {
    const normalized = parts[0].replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const decoded = atob(normalized + '='.repeat(padLen));
    const payload = JSON.parse(decoded);
    return (
      payload &&
      typeof payload === 'object' &&
      payload.type === 'otp' &&
      typeof payload.uid === 'string' &&
      payload.uid === expectedUid &&
      typeof payload.exp === 'number' &&
      Number.isFinite(payload.exp) &&
      nowMs <= payload.exp
    );
  } catch {
    return false;
  }
}

/**
 * Maps a server check-proof result to a session decision.
 * Only explicit INVALID_PROOF (or missing/expired/mismatched local proof)
 * forces the user back to the OTP screen.
 */
export function evaluateOtpProofCheckOutcome(
  result: CheckProofServerResult,
  proof: string,
  expectedUid: string,
  nowMs: number = Date.now()
): OtpProofCheckDecision {
  if (result.valid === true) {
    if (!result.uid || result.uid === expectedUid) {
      return 'allow';
    }
    return 'reject_to_otp';
  }
  if (result.reason === 'missing' || result.reason === 'invalid_proof') {
    return 'reject_to_otp';
  }
  if (isOfflineOtpProofUnexpired(proof, expectedUid, nowMs)) {
    return 'allow_degraded';
  }
  return 'reject_to_otp';
}

async function getRequiredIdToken(): Promise<string> {
  const currentUser = auth?.currentUser;
  if (!currentUser || typeof currentUser.getIdToken !== 'function') {
    return '';
  }
  try {
    return await currentUser.getIdToken();
  } catch {
    return '';
  }
}

export async function verifyLoginOtpOnServer(
  challenge: string,
  otp: string,
  remember: boolean = true
): Promise<VerifyOtpServerResult> {
  const idToken = await getRequiredIdToken();
  if (!idToken) {
    return {
      success: false,
      code: 'UNAUTHORIZED',
      error: 'Session expired, please log in again',
    };
  }

  try {
    const response = await fetch('/api/auth/verify-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        challenge: String(challenge || '').trim(),
        otp: normalizeOtpDigits(String(otp || '')),
        remember: remember === true,
      }),
    });

    const data = await response.json().catch(() => null);
    if (response.ok && data?.success && typeof data?.proof === 'string' && data.proof) {
      return {
        success: true,
        proof: data.proof,
        expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
      };
    }

    return {
      success: false,
      code: typeof data?.code === 'string' ? data.code : undefined,
      error:
        typeof data?.error === 'string' && data.error.trim()
          ? data.error.trim()
          : 'Incorrect verification code. Please try again.',
    };
  } catch {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      error: 'Could not reach verification service. Please check your connection and try again.',
    };
  }
}

export async function checkOtpProofOnServer(proof: string): Promise<CheckProofServerResult> {
  const cleanProof = (proof || '').trim();
  if (!cleanProof) {
    return { valid: false, reason: 'missing' };
  }

  const idToken = await getRequiredIdToken();
  if (!idToken) {
    // Token refresh can fail transiently while offline/resuming; do not treat as tampered proof.
    return { valid: false, reason: 'token_error' };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), OTP_PROOF_CHECK_TIMEOUT_MS)
    : null;

  try {
    const response = await fetch('/api/auth/check-proof', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ proof: cleanProof }),
      signal: controller?.signal,
    });

    const data = await response.json().catch(() => null);
    const code = typeof data?.code === 'string' ? data.code : undefined;

    if (response.ok && data?.valid === true) {
      setOtpProofLastVerifiedAt();
      return {
        valid: true,
        uid: typeof data.uid === 'string' ? data.uid : undefined,
        expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
        status: response.status,
      };
    }

    if (response.status === 503) {
      return { valid: false, status: response.status, code, reason: 'misconfigured' };
    }
    if (response.status === 429) {
      return { valid: false, status: response.status, code, reason: 'rate_limited' };
    }
    if (response.status >= 500) {
      return { valid: false, status: response.status, code, reason: 'server_error' };
    }
    if (response.status === 401 && code === 'INVALID_PROOF') {
      return { valid: false, status: response.status, code, reason: 'invalid_proof' };
    }
    if (response.status === 401) {
      return { valid: false, status: response.status, code, reason: 'unauthorized' };
    }

    return { valid: false, status: response.status, code, reason: 'server_error' };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { valid: false, reason: 'timeout' };
    }
    return { valid: false, reason: 'network' };
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}
