import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

export interface ImageKitJsonHttpResult {
  status: number;
  body: Record<string, unknown>;
}

interface AccountsLookupUser {
  localId?: string;
  email?: string;
  disabled?: boolean;
}

interface AccountsLookupResponse {
  users?: AccountsLookupUser[];
  error?: { message?: string };
}

export interface ImageKitEnvConfig {
  privateKey: string;
  publicKey: string;
  urlEndpoint: string;
  firebaseApiKey: string;
}

const RATE_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_USER_PER_MINUTE = 20;
const AUTH_VERIFY_TIMEOUT_MS = 10_000;
const EXPIRE_TTL_SECONDS = 30 * 60; // 30 minutes (ImageKit max is < 1 hour)

const userRateBuckets = new Map<string, number[]>();

let cachedFirebaseApiKey: string | null = null;

function readFirebaseApiKeyFromConfigFile(): string {
  if (cachedFirebaseApiKey !== null) return cachedFirebaseApiKey;
  const candidatePaths = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '../firebase-applet-config.json'),
  ];
  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { apiKey?: unknown };
        if (typeof parsed?.apiKey === 'string' && parsed.apiKey.trim()) {
          cachedFirebaseApiKey = parsed.apiKey.trim();
          return cachedFirebaseApiKey;
        }
      }
    } catch {
      // Ignore parse errors and try next candidate
    }
  }
  cachedFirebaseApiKey = '';
  return '';
}

export function getImageKitEnvConfig(): ImageKitEnvConfig {
  const privateKey = (process.env.IMAGEKIT_PRIVATE_KEY || '').trim();
  const publicKey = (process.env.IMAGEKIT_PUBLIC_KEY || '').trim();
  const urlEndpoint = (process.env.IMAGEKIT_URL_ENDPOINT || '').trim().replace(/\/+$/, '');
  const firebaseApiKey = (
    process.env.FIREBASE_API_KEY ||
    process.env.VITE_FIREBASE_API_KEY ||
    readFirebaseApiKeyFromConfigFile()
  ).trim();
  return {
    privateKey,
    publicKey,
    urlEndpoint,
    firebaseApiKey,
  };
}

function getHeader(req: IncomingMessage, name: string): string {
  const val = req.headers?.[name.toLowerCase()];
  if (Array.isArray(val)) return val[0] || '';
  return typeof val === 'string' ? val : '';
}

export function extractBearerToken(req: IncomingMessage): string {
  const authHeader = getHeader(req, 'authorization').trim();
  if (!authHeader) return '';
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
  return match?.[1]?.trim() || '';
}

function checkAndRecordUserRateLimit(uid: string, nowMs = Date.now()): boolean {
  const prev = userRateBuckets.get(uid) || [];
  const active = prev.filter((ts) => nowMs - ts < RATE_WINDOW_MS);
  if (active.length >= MAX_REQUESTS_PER_USER_PER_MINUTE) {
    userRateBuckets.set(uid, active);
    return true;
  }
  active.push(nowMs);
  userRateBuckets.set(uid, active);
  if (userRateBuckets.size > 2000) {
    for (const [key, stamps] of userRateBuckets.entries()) {
      if (stamps.every((ts) => nowMs - ts >= RATE_WINDOW_MS)) {
        userRateBuckets.delete(key);
      }
    }
  }
  return false;
}

export type FetchLike = typeof fetch;

let testFetchOverride: FetchLike | null = null;
let testNowOverride: (() => number) | null = null;

export function __setImageKitAuthTestHooks(hooks: {
  fetchImpl?: FetchLike | null;
  nowMs?: (() => number) | null;
  resetRateLimit?: boolean;
}): void {
  if ('fetchImpl' in hooks) {
    testFetchOverride = hooks.fetchImpl ?? null;
  }
  if ('nowMs' in hooks) {
    testNowOverride = hooks.nowMs ?? null;
  }
  if (hooks.resetRateLimit) {
    userRateBuckets.clear();
  }
}

export function __resetImageKitRateLimitForTest(): void {
  userRateBuckets.clear();
}

/**
 * Verifies a Firebase Auth ID token using Firebase Auth REST accounts:lookup
 * WITHOUT performing any Firestore read.
 */
export async function verifyFirebaseIdTokenWithoutFirestore(
  idToken: string,
  firebaseApiKey: string
): Promise<{ uid: string } | null> {
  if (!idToken || !firebaseApiKey) return null;
  const fetchFn = testFetchOverride || fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AUTH_VERIFY_TIMEOUT_MS);

  try {
    const endpoint = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
      firebaseApiKey
    )}`;
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ idToken }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as AccountsLookupResponse;
    const user = Array.isArray(data?.users) ? data.users[0] : undefined;
    if (!user?.localId || user.disabled === true) {
      return null;
    }
    return { uid: String(user.localId) };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function generateImageKitUploadSignature(params: {
  privateKey: string;
  token?: string;
  expire?: number;
}): { token: string; expire: number; signature: string } {
  const nowSec = Math.floor((testNowOverride ? testNowOverride() : Date.now()) / 1000);
  const token = (params.token || crypto.randomUUID()).trim();
  const expire = Number.isFinite(params.expire) ? Number(params.expire) : nowSec + EXPIRE_TTL_SECONDS;
  const signature = crypto
    .createHmac('sha1', params.privateKey)
    .update(`${token}${expire}`)
    .digest('hex');

  return { token, expire, signature };
}

function isImageKitStatusQuery(req: IncomingMessage): boolean {
  if (String(req.method || 'GET').toUpperCase() !== 'GET') return false;
  const rawUrl = String(req.url || '');
  if (!rawUrl.includes('?')) return false;
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    return parsed.searchParams.get('mode') === 'status';
  } catch {
    return false;
  }
}

export async function handleImageKitAuthRequest(
  req: IncomingMessage
): Promise<ImageKitJsonHttpResult> {
  if (isImageKitStatusQuery(req)) {
    const config = getImageKitEnvConfig();
    const configured = Boolean(config.privateKey && config.publicKey && config.urlEndpoint);
    // Never return keys, signatures, or endpoint URLs from unauthenticated status checks
    return {
      status: 200,
      body: {
        ok: true,
        mode: 'status',
        configured,
        hasPrivateKey: Boolean(config.privateKey),
        hasPublicKey: Boolean(config.publicKey),
        hasUrlEndpoint: Boolean(config.urlEndpoint),
      },
    };
  }

  const idToken = extractBearerToken(req);
  if (!idToken) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Authentication required. Sign in and include a Bearer token.',
      },
    };
  }

  const config = getImageKitEnvConfig();
  if (!config.firebaseApiKey) {
    return {
      status: 500,
      body: {
        ok: false,
        code: 'AUTH_CONFIG_MISSING',
        error: 'Firebase authentication verification is not configured on the server.',
      },
    };
  }

  const verifiedUser = await verifyFirebaseIdTokenWithoutFirestore(idToken, config.firebaseApiKey);
  if (!verifiedUser) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'INVALID_TOKEN',
        error: 'Invalid or expired authentication session. Please sign in again.',
      },
    };
  }

  const nowMs = testNowOverride ? testNowOverride() : Date.now();
  if (checkAndRecordUserRateLimit(verifiedUser.uid, nowMs)) {
    return {
      status: 429,
      body: {
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Upload auth rate limit exceeded (max 20 requests per minute). Please wait a moment and try again.',
      },
    };
  }

  if (!config.privateKey || !config.publicKey || !config.urlEndpoint) {
    return {
      status: 500,
      body: {
        ok: false,
        code: 'IMAGEKIT_NOT_CONFIGURED',
        error:
          'ImageKit server environment variables are not configured. Set IMAGEKIT_PRIVATE_KEY, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_URL_ENDPOINT.',
      },
    };
  }

  const authParams = generateImageKitUploadSignature({
    privateKey: config.privateKey,
  });

  // Never include IMAGEKIT_PRIVATE_KEY in the response payload or logs.
  return {
    status: 200,
    body: {
      token: authParams.token,
      expire: authParams.expire,
      signature: authParams.signature,
      publicKey: config.publicKey,
      urlEndpoint: config.urlEndpoint,
    },
  };
}

export function sendImageKitJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>
): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
