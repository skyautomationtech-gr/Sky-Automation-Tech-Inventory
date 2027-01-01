import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  LOGIN_OTP_CHALLENGE_TTL_MS,
  LOGIN_OTP_PROOF_TTL_MS,
  LOGIN_OTP_TRUSTED_PROOF_TTL_MS,
  decodeBase64UrlJson,
  decodeStrictHmacSig,
  encodeBase64UrlJson,
  extractBearerHeader,
  getAuthProofSecret,
  getClientIp,
  getFirebaseServerConfig,
  hmacSha256Buffer,
  isAllowedOrigin,
  readJsonBody,
  sha256Hex,
  verifyFirebaseIdToken,
  type JsonHttpResult,
} from './_smtp.js';

const VERIFY_FAILURE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const VERIFY_BLOCK_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const MAX_VERIFY_FAILURES = 5;
const OTP_REGEX = /^\d{6}$/;

/**
 * Normalizes OTP input by converting Bengali (০-৯) and Arabic-Indic (٠-٩) digits
 * to ASCII (0-9), trimming whitespace, and removing any non-digit characters.
 * Leading zeros are preserved because the value remains a string.
 */
export function normalizeOtpDigits(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u09E6-\u09EF]/g, (ch) => String(ch.charCodeAt(0) - 0x09e6))
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/\D+/g, '')
    .trim();
}

interface FailureBucket {
  timestamps: number[];
  blockedUntil: number;
}

const verifyFailureBuckets = new Map<string, FailureBucket>();
const usedChallengeNonces = new Map<string, number>();

let testNowOverride: (() => number) | null = null;

export function __setAuthProofTestHooks(hooks: {
  nowMs?: (() => number) | null;
  resetState?: boolean;
}): void {
  if ('nowMs' in hooks) {
    testNowOverride = hooks.nowMs ?? null;
  }
  if (hooks.resetState) {
    verifyFailureBuckets.clear();
    usedChallengeNonces.clear();
  }
}

function nowMillis(): number {
  return testNowOverride ? testNowOverride() : Date.now();
}

function timingSafeEqualBuffers(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createOtpProof(
  uid: string,
  secret: string,
  nowMs: number = nowMillis(),
  options?: { remember?: boolean }
): { proof: string; expiresAt: number } {
  // Strictly server-controlled TTL: 30 days for trusted device, 12 hours otherwise.
  const ttlMs = options?.remember === true ? LOGIN_OTP_TRUSTED_PROOF_TTL_MS : LOGIN_OTP_PROOF_TTL_MS;
  const expiresAt = nowMs + ttlMs;
  const payload = {
    uid,
    exp: expiresAt,
    type: 'otp' as const,
  };
  const payloadB64 = encodeBase64UrlJson(payload);
  // Domain-separated prefix ensures a challenge token can never be replayed as a proof token
  const sig = hmacSha256Buffer(secret, `proof.${payloadB64}`).toString('base64url');
  return {
    proof: `${payloadB64}.${sig}`,
    expiresAt,
  };
}

export function verifyOtpChallengeSignature(
  challenge: string,
  otp: string,
  expectedUid: string,
  secret: string,
  nowMs: number = nowMillis()
): { valid: true; nonce: string } | { valid: false } {
  if (typeof challenge !== 'string' || typeof otp !== 'string') {
    return { valid: false };
  }
  const cleanOtp = normalizeOtpDigits(otp);
  if (!OTP_REGEX.test(cleanOtp)) {
    return { valid: false };
  }

  const parts = challenge.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false };
  }
  const [payloadB64, sigB64] = parts;
  const providedSig = decodeStrictHmacSig(sigB64);
  const payload = decodeBase64UrlJson(payloadB64);
  if (!providedSig || !payload) {
    return { valid: false };
  }

  const { uid, nonce, exp } = payload;
  if (
    typeof uid !== 'string' ||
    !uid ||
    typeof nonce !== 'string' ||
    nonce.length < 16 ||
    typeof exp !== 'number' ||
    !Number.isFinite(exp)
  ) {
    return { valid: false };
  }

  const expectedOtpHash = sha256Hex(`${cleanOtp}${nonce}`);
  const expectedSig = hmacSha256Buffer(secret, `${payloadB64}.${expectedOtpHash}`);
  if (!timingSafeEqualBuffers(providedSig, expectedSig)) {
    return { valid: false };
  }
  if (uid !== expectedUid || nowMs > exp) {
    return { valid: false };
  }

  pruneUsedNonces(nowMs);
  if (usedChallengeNonces.has(nonce)) {
    return { valid: false };
  }

  return { valid: true, nonce };
}

function markChallengeNonceUsed(nonce: string, nowMs: number = nowMillis()): void {
  pruneUsedNonces(nowMs);
  usedChallengeNonces.set(nonce, nowMs + LOGIN_OTP_CHALLENGE_TTL_MS);
}

function pruneUsedNonces(nowMs: number): void {
  if (usedChallengeNonces.size < 500) return;
  for (const [key, exp] of usedChallengeNonces.entries()) {
    if (nowMs > exp) {
      usedChallengeNonces.delete(key);
    }
  }
}

export function verifyOtpProofToken(
  proof: string,
  expectedUid: string,
  secret: string,
  nowMs: number = nowMillis()
): { valid: true; uid: string; expiresAt: number } | { valid: false } {
  if (typeof proof !== 'string' || !proof.trim()) {
    return { valid: false };
  }
  const parts = proof.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false };
  }
  const [payloadB64, sigB64] = parts;
  const providedSig = decodeStrictHmacSig(sigB64);
  if (!providedSig) {
    return { valid: false };
  }

  const expectedSig = hmacSha256Buffer(secret, `proof.${payloadB64}`);
  if (!timingSafeEqualBuffers(providedSig, expectedSig)) {
    return { valid: false };
  }

  const payload = decodeBase64UrlJson(payloadB64);
  if (!payload) {
    return { valid: false };
  }

  const { uid, exp, type } = payload;
  if (
    type !== 'otp' ||
    typeof uid !== 'string' ||
    uid !== expectedUid ||
    typeof exp !== 'number' ||
    !Number.isFinite(exp) ||
    nowMs > exp
  ) {
    return { valid: false };
  }

  return { valid: true, uid, expiresAt: exp };
}

function getBucket(key: string, nowMs: number): FailureBucket {
  const existing = verifyFailureBuckets.get(key);
  if (!existing) {
    return { timestamps: [], blockedUntil: 0 };
  }
  const activeTimestamps = existing.timestamps.filter((ts) => nowMs - ts < VERIFY_FAILURE_WINDOW_MS);
  const blockedUntil = existing.blockedUntil > nowMs ? existing.blockedUntil : 0;
  const updated = { timestamps: activeTimestamps, blockedUntil };
  if (activeTimestamps.length === 0 && blockedUntil === 0) {
    verifyFailureBuckets.delete(key);
  } else {
    verifyFailureBuckets.set(key, updated);
  }
  return updated;
}

function isVerifyBlocked(key: string, nowMs: number): boolean {
  return getBucket(key, nowMs).blockedUntil > nowMs;
}

function recordVerifyFailure(key: string, nowMs: number): void {
  const bucket = getBucket(key, nowMs);
  bucket.timestamps.push(nowMs);
  if (bucket.timestamps.length >= MAX_VERIFY_FAILURES) {
    bucket.blockedUntil = nowMs + VERIFY_BLOCK_DURATION_MS;
  }
  verifyFailureBuckets.set(key, bucket);

  if (verifyFailureBuckets.size > 2000) {
    for (const [k, b] of verifyFailureBuckets.entries()) {
      if (b.blockedUntil <= nowMs && b.timestamps.every((ts) => nowMs - ts >= VERIFY_FAILURE_WINDOW_MS)) {
        verifyFailureBuckets.delete(k);
      }
    }
  }
}

export async function handleVerifyOtpRequest(
  req: IncomingMessage & { body?: any },
  parsedBody?: Record<string, any> | null
): Promise<JsonHttpResult> {
  if (!isAllowedOrigin(req)) {
    return {
      status: 403,
      body: { success: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' },
    };
  }

  const secret = getAuthProofSecret();
  if (!secret) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'AUTH_PROOF_SECRET_NOT_CONFIGURED',
        error: 'Authentication proof secret is not configured on the server.',
      },
    };
  }

  const { token } = extractBearerHeader(req);
  if (!token) {
    return {
      status: 401,
      body: { success: false, code: 'UNAUTHORIZED', error: 'Authentication required.' },
    };
  }

  const firebaseConfig = getFirebaseServerConfig();
  if (!firebaseConfig.apiKey) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'AUTH_CONFIG_MISSING',
        error: 'Server authentication verification is unavailable.',
      },
    };
  }

  const verifiedUser = await verifyFirebaseIdToken(token, firebaseConfig.apiKey);
  if (!verifiedUser) {
    return {
      status: 401,
      body: { success: false, code: 'UNAUTHORIZED', error: 'Authentication token is invalid or expired.' },
    };
  }

  const nowMs = nowMillis();
  const clientIp = getClientIp(req);
  const uidBucketKey = `uid:verify:${verifiedUser.uid}`;
  const ipBucketKey = `ip:verify:${clientIp}`;

  if (isVerifyBlocked(uidBucketKey, nowMs) || isVerifyBlocked(ipBucketKey, nowMs)) {
    return {
      status: 429,
      body: {
        success: false,
        code: 'TOO_MANY_ATTEMPTS',
        error: 'Too many incorrect verification attempts. Please wait 15 minutes and try again.',
      },
    };
  }

  const body = parsedBody !== undefined ? parsedBody : await readJsonBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_BODY', error: 'Invalid JSON request payload.' },
    };
  }

  const challenge = typeof body.challenge === 'string' ? body.challenge.trim() : '';
  const otp = typeof body.otp === 'string' ? normalizeOtpDigits(body.otp) : '';

  if (!challenge || !OTP_REGEX.test(otp)) {
    recordVerifyFailure(uidBucketKey, nowMs);
    recordVerifyFailure(ipBucketKey, nowMs);
    return {
      status: 401,
      body: {
        success: false,
        code: 'INVALID_OTP',
        error: 'Invalid or expired verification code.',
      },
    };
  }

  const check = verifyOtpChallengeSignature(challenge, otp, verifiedUser.uid, secret, nowMs);
  if (!check.valid) {
    recordVerifyFailure(uidBucketKey, nowMs);
    recordVerifyFailure(ipBucketKey, nowMs);
    return {
      status: 401,
      body: {
        success: false,
        code: 'INVALID_OTP',
        error: 'Invalid or expired verification code.',
      },
    };
  }

  markChallengeNonceUsed(check.nonce, nowMs);
  verifyFailureBuckets.delete(uidBucketKey);

  // Only accept strict boolean `remember === true`; ignore any client-supplied exp/ttl/duration.
  const remember = body.remember === true;
  const { proof, expiresAt } = createOtpProof(verifiedUser.uid, secret, nowMs, { remember });
  return {
    status: 200,
    body: {
      success: true,
      proof,
      expiresAt,
    },
  };
}

export async function handleCheckProofRequest(
  req: IncomingMessage & { body?: any },
  parsedBody?: Record<string, any> | null
): Promise<JsonHttpResult> {
  if (!isAllowedOrigin(req)) {
    return {
      status: 403,
      body: { valid: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' },
    };
  }

  const secret = getAuthProofSecret();
  if (!secret) {
    return {
      status: 503,
      body: {
        valid: false,
        code: 'AUTH_PROOF_SECRET_NOT_CONFIGURED',
        error: 'Authentication proof secret is not configured on the server.',
      },
    };
  }

  const { token } = extractBearerHeader(req);
  if (!token) {
    return {
      status: 401,
      body: { valid: false, code: 'UNAUTHORIZED', error: 'Authentication required.' },
    };
  }

  const firebaseConfig = getFirebaseServerConfig();
  if (!firebaseConfig.apiKey) {
    return {
      status: 503,
      body: {
        valid: false,
        code: 'AUTH_CONFIG_MISSING',
        error: 'Server authentication verification is unavailable.',
      },
    };
  }

  const verifiedUser = await verifyFirebaseIdToken(token, firebaseConfig.apiKey);
  if (!verifiedUser) {
    return {
      status: 401,
      body: { valid: false, code: 'UNAUTHORIZED', error: 'Authentication token is invalid or expired.' },
    };
  }

  const body = parsedBody !== undefined ? parsedBody : await readJsonBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      status: 400,
      body: { valid: false, code: 'INVALID_BODY', error: 'Invalid JSON request payload.' },
    };
  }

  const proof = typeof body.proof === 'string' ? body.proof.trim() : '';
  if (!proof) {
    return {
      status: 401,
      body: { valid: false, code: 'INVALID_PROOF', error: 'Verification session is missing or invalid.' },
    };
  }

  const verifiedProof = verifyOtpProofToken(proof, verifiedUser.uid, secret, nowMillis());
  if (!verifiedProof.valid) {
    return {
      status: 401,
      body: { valid: false, code: 'INVALID_PROOF', error: 'Verification session is invalid or expired.' },
    };
  }

  return {
    status: 200,
    body: {
      valid: true,
      uid: verifiedProof.uid,
      expiresAt: verifiedProof.expiresAt,
    },
  };
}
