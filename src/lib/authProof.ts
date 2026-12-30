import { auth } from '../firebase/config';

export const OTP_PROOF_STORAGE_KEY = 'sat_otp_proof';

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

export interface CheckProofServerResult {
  valid: boolean;
  uid?: string;
  expiresAt?: number;
  reason?: 'missing' | 'invalid' | 'misconfigured' | 'network';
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

export function saveOtpProof(proof: string): void {
  if (typeof window === 'undefined' || !proof) return;
  try {
    sessionStorage.setItem(OTP_PROOF_STORAGE_KEY, proof);
    localStorage.setItem(OTP_PROOF_STORAGE_KEY, proof);
  } catch {}
}

export function clearOtpProof(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(OTP_PROOF_STORAGE_KEY);
    localStorage.removeItem(OTP_PROOF_STORAGE_KEY);
  } catch {}
}

/**
 * Decodes only the payload portion of a stored proof for OFFLINE fallback
 * checks (APK without internet). Never used as a substitute for server
 * verification when online.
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
  otp: string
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
    return { valid: false, reason: 'invalid' };
  }

  try {
    const response = await fetch('/api/auth/check-proof', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ proof: cleanProof }),
    });

    if (response.status === 503) {
      return { valid: false, reason: 'misconfigured' };
    }

    const data = await response.json().catch(() => null);
    if (response.ok && data?.valid === true) {
      return {
        valid: true,
        uid: typeof data.uid === 'string' ? data.uid : undefined,
        expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
      };
    }

    return { valid: false, reason: 'invalid' };
  } catch {
    return { valid: false, reason: 'network' };
  }
}
