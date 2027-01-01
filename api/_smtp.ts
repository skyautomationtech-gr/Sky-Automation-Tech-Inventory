import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import nodemailer from 'nodemailer';

const DEFAULT_SMTP_USER = 'skyautomationtech@gmail.com';
const DEFAULT_PUBLIC_APP_URL = 'https://sat-erp.vercel.app';
const PERMANENT_SUPER_ADMIN_EMAIL = 'skyautomationtech@gmail.com';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_REGEX = /^\d{6}$/;
const ALLOWED_OTP_FLOWS = new Set(['login', 'signup', 'forgot_password']);

const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_UNAUTH_OTP_PER_IP = 3;
const MAX_UNAUTH_OTP_PER_EMAIL = 3;
const MAX_AUTH_OTP_PER_IP = 15;
const MAX_AUTH_OTP_PER_EMAIL = 6;
const MAX_WELCOME_PER_IP = 20;
const MAX_WELCOME_PER_UID = 20;
const MAX_BODY_BYTES = 32 * 1024;
const AUTH_VERIFY_TIMEOUT_MS = 10_000;
export const MIN_AUTH_PROOF_SECRET_LENGTH = 32;
export const LOGIN_OTP_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const LOGIN_OTP_PROOF_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const LOGIN_OTP_TRUSTED_PROOF_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (trusted device)
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

const rateBuckets = new Map<string, number[]>();

export interface JsonHttpResult {
  status: number;
  body: Record<string, any>;
}

export type FetchLike = typeof fetch;

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

interface AccountsLookupUser {
  localId?: string;
  email?: string;
  emailVerified?: boolean;
  disabled?: boolean;
}

interface AccountsLookupResponse {
  users?: AccountsLookupUser[];
}

interface FirestoreUserDocResponse {
  fields?: {
    role?: { stringValue?: string };
    active?: { booleanValue?: boolean };
    status?: { stringValue?: string };
  };
}

interface FirebaseAppletConfigFile {
  apiKey?: unknown;
  projectId?: unknown;
  firestoreDatabaseId?: unknown;
}

interface SmtpTransporterLike {
  sendMail(mailOptions: Record<string, any>): Promise<any>;
}

let cachedConfigFile: FirebaseAppletConfigFile | null | undefined;
let testFetchOverride: FetchLike | null = null;
let testNowOverride: (() => number) | null = null;
let testTransporterFactoryOverride: ((user: string, pass: string) => SmtpTransporterLike) | null = null;

export function __setSmtpTestHooks(hooks: {
  fetchImpl?: FetchLike | null;
  nowMs?: (() => number) | null;
  transporterFactory?: ((user: string, pass: string) => SmtpTransporterLike) | null;
  resetRateLimits?: boolean;
}): void {
  if ('fetchImpl' in hooks) {
    testFetchOverride = hooks.fetchImpl ?? null;
  }
  if ('nowMs' in hooks) {
    testNowOverride = hooks.nowMs ?? null;
  }
  if ('transporterFactory' in hooks) {
    testTransporterFactoryOverride = hooks.transporterFactory ?? null;
  }
  if (hooks.resetRateLimits) {
    rateBuckets.clear();
  }
}

function nowMillis(): number {
  return testNowOverride ? testNowOverride() : Date.now();
}

function readFirebaseConfigFile(): FirebaseAppletConfigFile | null {
  if (cachedConfigFile !== undefined) return cachedConfigFile;
  const candidatePath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  try {
    if (fs.existsSync(candidatePath)) {
      const parsed = JSON.parse(fs.readFileSync(candidatePath, 'utf8')) as FirebaseAppletConfigFile;
      cachedConfigFile = parsed && typeof parsed === 'object' ? parsed : null;
      return cachedConfigFile;
    }
  } catch {
    // Ignore file read/parse issues
  }
  cachedConfigFile = null;
  return null;
}

export function getFirebaseServerConfig(): {
  apiKey: string;
  projectId: string;
  databaseId: string;
} {
  const fileConfig = readFirebaseConfigFile();
  const fileApiKey = typeof fileConfig?.apiKey === 'string' ? fileConfig.apiKey.trim() : '';
  const fileProjectId = typeof fileConfig?.projectId === 'string' ? fileConfig.projectId.trim() : '';
  const fileDatabaseId =
    typeof fileConfig?.firestoreDatabaseId === 'string' ? fileConfig.firestoreDatabaseId.trim() : '';

  const apiKey = (
    process.env.FIREBASE_API_KEY ||
    process.env.VITE_FIREBASE_API_KEY ||
    fileApiKey
  ).trim();

  const projectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    fileProjectId
  ).trim();

  const databaseId = (
    process.env.FIREBASE_DATABASE_ID ||
    process.env.VITE_FIREBASE_DATABASE_ID ||
    fileDatabaseId ||
    '(default)'
  ).trim();

  return { apiKey, projectId, databaseId };
}

export function getServerPublicAppUrl(): string {
  const candidates = [
    process.env.APP_PUBLIC_URL,
    process.env.VITE_PUBLIC_APP_URL,
    process.env.APP_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
    DEFAULT_PUBLIC_APP_URL,
  ];

  for (const raw of candidates) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin.replace(/\/+$/, '');
      }
    } catch {
      // Try next candidate
    }
  }
  return DEFAULT_PUBLIC_APP_URL;
}

function getHeader(req: IncomingMessage, name: string): string {
  const val = req.headers?.[name.toLowerCase()];
  if (Array.isArray(val)) return val[0] || '';
  return typeof val === 'string' ? val : '';
}

export function extractBearerHeader(req: IncomingMessage): {
  hasAuthHeader: boolean;
  token: string;
} {
  const authHeader = getHeader(req, 'authorization').trim();
  if (!authHeader) {
    return { hasAuthHeader: false, token: '' };
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
  return {
    hasAuthHeader: true,
    token: match?.[1]?.trim() || '',
  };
}

export function getAuthProofSecret(): string | null {
  const raw = typeof process.env.AUTH_PROOF_SECRET === 'string'
    ? process.env.AUTH_PROOF_SECRET.trim()
    : '';
  if (raw.length < MIN_AUTH_PROOF_SECRET_LENGTH) {
    return null;
  }
  return raw;
}

export function generateServerLoginOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hmacSha256Buffer(secret: string, data: string): Buffer {
  return crypto.createHmac('sha256', secret).update(data, 'utf8').digest();
}

export function encodeBase64UrlJson(obj: Record<string, any>): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

export function decodeBase64UrlJson(segment: string): Record<string, any> | null {
  if (!segment || !BASE64URL_REGEX.test(segment) || segment.length > 2048) {
    return null;
  }
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, any>;
  } catch {
    return null;
  }
}

export function decodeStrictHmacSig(segment: string): Buffer | null {
  if (!segment || !BASE64URL_REGEX.test(segment)) {
    return null;
  }
  try {
    const buf = Buffer.from(segment, 'base64url');
    if (buf.length !== 32 || buf.toString('base64url') !== segment) {
      return null;
    }
    return buf;
  } catch {
    return null;
  }
}

export function createOtpChallenge(
  uid: string,
  otp: string,
  secret: string,
  nowMs: number = nowMillis()
): { challenge: string; expiresAt: number } {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const expiresAt = nowMs + LOGIN_OTP_CHALLENGE_TTL_MS;
  const payload = { uid, nonce, exp: expiresAt };
  const payloadB64 = encodeBase64UrlJson(payload);
  const otpHash = sha256Hex(`${otp}${nonce}`);
  const sig = hmacSha256Buffer(secret, `${payloadB64}.${otpHash}`).toString('base64url');
  return {
    challenge: `${payloadB64}.${sig}`,
    expiresAt,
  };
}

function isRateLimited(bucketKey: string, maxRequests: number): boolean {
  const now = nowMillis();
  const prev = rateBuckets.get(bucketKey) || [];
  const active = prev.filter((ts) => now - ts < RATE_WINDOW_MS);
  if (active.length >= maxRequests) {
    rateBuckets.set(bucketKey, active);
    return true;
  }
  active.push(now);
  rateBuckets.set(bucketKey, active);
  if (rateBuckets.size > 2000) {
    for (const [key, stamps] of rateBuckets.entries()) {
      if (stamps.every((ts) => now - ts >= RATE_WINDOW_MS)) {
        rateBuckets.delete(key);
      }
    }
  }
  return false;
}

export function getClientIp(req: IncomingMessage): string {
  const fwd = getHeader(req, 'x-forwarded-for');
  if (fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripControlChars(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\0\x00-\x1f\x7f]/g, ' ').trim().slice(0, maxLen);
}

export function getSmtpConfig() {
  const user = (
    process.env.SMTP_USER ||
    process.env.GMAIL_USER ||
    process.env.EMAIL_USER ||
    DEFAULT_SMTP_USER
  ).trim();
  const rawPass =
    process.env.SMTP_APP_PASSWORD ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.SMTP_PASSWORD ||
    process.env.GMAIL_PASS ||
    process.env.SMTP_PASS ||
    '';
  const pass = rawPass.replace(/\s+/g, '').trim();
  return { user, pass };
}

function parseAllowedHostFromValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withProto);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.host.toLowerCase();
  } catch {
    return '';
  }
}

function getAllowedHosts(req: IncomingMessage): Set<string> {
  const hosts = new Set<string>();
  const requestHostHeaders = [getHeader(req, 'x-forwarded-host'), getHeader(req, 'host')];
  for (const headerVal of requestHostHeaders) {
    for (const part of headerVal.split(',')) {
      const normalized = part.trim().toLowerCase();
      if (normalized) hosts.add(normalized);
    }
  }

  const configuredHosts = [
    process.env.APP_PUBLIC_URL || '',
    process.env.VITE_PUBLIC_APP_URL || '',
    process.env.APP_URL || '',
    process.env.VERCEL_URL || '',
    process.env.VERCEL_PROJECT_PRODUCTION_URL || '',
    process.env.VERCEL_BRANCH_URL || '',
  ];
  for (const raw of configuredHosts) {
    const parsedHost = parseAllowedHostFromValue(raw);
    if (parsedHost) hosts.add(parsedHost);
  }

  return hosts;
}

export function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  allowedMethods: string
): boolean {
  const allowedHosts = getAllowedHosts(req);
  const origin = getHeader(req, 'origin').trim();

  res.setHeader('Vary', 'Origin');

  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
      }
      const originHost = parsed.host.toLowerCase();
      if (allowedHosts.size === 0 || !allowedHosts.has(originHost)) {
        return false;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', allowedMethods);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      return true;
    } catch {
      return false;
    }
  }

  const referer = getHeader(req, 'referer').trim();
  if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
      }
      const refHost = parsed.host.toLowerCase();
      return allowedHosts.size > 0 && allowedHosts.has(refHost);
    } catch {
      return false;
    }
  }

  if (String(req.method || 'GET').toUpperCase() === 'GET') {
    return allowedHosts.size > 0;
  }

  return getHeader(req, 'x-requested-with') === 'XMLHttpRequest';
}

export function isAllowedOrigin(req: IncomingMessage): boolean {
  const allowedHosts = getAllowedHosts(req);
  const origin = getHeader(req, 'origin').trim();
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const originHost = parsed.host.toLowerCase();
      return allowedHosts.size > 0 && allowedHosts.has(originHost);
    } catch {
      return false;
    }
  }

  const referer = getHeader(req, 'referer').trim();
  if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const refHost = parsed.host.toLowerCase();
      return allowedHosts.size > 0 && allowedHosts.has(refHost);
    } catch {
      return false;
    }
  }

  return getHeader(req, 'x-requested-with') === 'XMLHttpRequest';
}

export async function verifyFirebaseIdToken(
  idToken: string,
  firebaseApiKey: string
): Promise<VerifiedFirebaseUser | null> {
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

    const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    return {
      uid: String(user.localId),
      email,
      emailVerified: user.emailVerified === true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function verifyAdminCallerViaFirestore(
  verifiedUser: VerifiedFirebaseUser,
  idToken: string,
  projectId: string,
  databaseId: string
): Promise<'ok' | 'unauthorized' | 'forbidden' | 'error'> {
  if (verifiedUser.emailVerified && verifiedUser.email === PERMANENT_SUPER_ADMIN_EMAIL) {
    return 'ok';
  }
  if (!projectId || !databaseId) {
    return 'error';
  }

  const fetchFn = testFetchOverride || fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AUTH_VERIFY_TIMEOUT_MS);

  try {
    const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(
      verifiedUser.uid
    )}`;

    const response = await fetchFn(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal: controller.signal,
    });

    if (response.status === 401) return 'unauthorized';
    if (response.status === 403 || response.status === 404) return 'forbidden';
    if (!response.ok) return 'error';

    const docData = (await response.json()) as FirestoreUserDocResponse;
    const fields = docData?.fields;
    if (!fields || typeof fields !== 'object') {
      return 'forbidden';
    }

    const active =
      fields.active && typeof fields.active.booleanValue === 'boolean'
        ? fields.active.booleanValue
        : true;
    const status =
      typeof fields.status?.stringValue === 'string'
        ? fields.status.stringValue.trim().toLowerCase()
        : 'approved';
    const role =
      typeof fields.role?.stringValue === 'string'
        ? fields.role.stringValue.trim().toLowerCase()
        : 'staff';

    if (
      active !== false &&
      status === 'approved' &&
      (role === 'admin' || role === 'superadmin' || role === 'super_admin')
    ) {
      return 'ok';
    }
    return 'forbidden';
  } catch {
    return 'error';
  } finally {
    clearTimeout(timeoutId);
  }
}

function createGmailTransporter(user: string, pass: string): SmtpTransporterLike {
  if (testTransporterFactoryOverride) {
    return testTransporterFactoryOverride(user, pass);
  }
  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    auth: {
      user,
      pass,
    },
  });
}

function formatSmtpError(err: any): string {
  const code = String(err?.code || '').toUpperCase();
  const respCode = Number(err?.responseCode || 0);
  if (code === 'EAUTH' || respCode === 535 || respCode === 534) {
    return 'Email delivery authentication failed.';
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION') {
    return 'Could not connect to email delivery server.';
  }
  return 'Could not deliver email at this time.';
}

export async function readJsonBody(req: IncomingMessage & { body?: any }): Promise<Record<string, any> | null> {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body as Record<string, any>;
  }
  if (typeof req.body === 'string') {
    try {
      const parsed = JSON.parse(req.body);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  return await new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      resolve(null);
    });
  });
}

export function sendJson(res: ServerResponse, status: number, payload: Record<string, any>) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(status === 204 ? '' : JSON.stringify(payload));
}

export function handleEmailStatus(): JsonHttpResult {
  const { user, pass } = getSmtpConfig();
  return {
    status: 200,
    body: {
      ok: true,
      smtpConfigured: Boolean(user && pass),
    },
  };
}

export async function handleSendOtpRequest(
  req: IncomingMessage & { body?: any },
  parsedBody?: Record<string, any> | null
): Promise<JsonHttpResult> {
  if (!isAllowedOrigin(req)) {
    return {
      status: 403,
      body: { success: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' },
    };
  }

  const firebaseConfig = getFirebaseServerConfig();
  const { hasAuthHeader, token } = extractBearerHeader(req);
  let verifiedUser: VerifiedFirebaseUser | null = null;

  if (hasAuthHeader) {
    if (!token) {
      return {
        status: 401,
        body: { success: false, code: 'UNAUTHORIZED', error: 'Invalid authentication token.' },
      };
    }
    if (!firebaseConfig.apiKey) {
      return {
        status: 500,
        body: { success: false, code: 'AUTH_CONFIG_MISSING', error: 'Server authentication verification is unavailable.' },
      };
    }
    verifiedUser = await verifyFirebaseIdToken(token, firebaseConfig.apiKey);
    if (!verifiedUser || !verifiedUser.email) {
      return {
        status: 401,
        body: { success: false, code: 'UNAUTHORIZED', error: 'Authentication token is invalid or expired.' },
      };
    }
  }

  const body = parsedBody !== undefined ? parsedBody : await readJsonBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_BODY', error: 'Invalid JSON request payload.' },
    };
  }

  const flowRaw = typeof body.flow === 'string' ? body.flow.trim().toLowerCase() : '';
  if (flowRaw && !ALLOWED_OTP_FLOWS.has(flowRaw)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_FLOW', error: 'Unsupported verification flow.' },
    };
  }

  const isLoginFlow = flowRaw === 'login';
  let authProofSecret: string | null = null;
  if (isLoginFlow) {
    if (!verifiedUser) {
      return {
        status: 401,
        body: { success: false, code: 'UNAUTHORIZED', error: 'Authentication required for login verification.' },
      };
    }
    authProofSecret = getAuthProofSecret();
    if (!authProofSecret) {
      return {
        status: 503,
        body: {
          success: false,
          code: 'AUTH_PROOF_SECRET_NOT_CONFIGURED',
          error: 'Authentication proof secret is not configured on the server.',
        },
      };
    }
  }

  if (body.name !== undefined && typeof body.name !== 'string') {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_NAME', error: 'Recipient name must be text.' },
    };
  }

  // For login flow, ALWAYS generate OTP on the server and ignore any client-supplied otp.
  const otpRaw = isLoginFlow
    ? generateServerLoginOtp()
    : typeof body.otp === 'string'
      ? body.otp.trim()
      : '';
  if (!OTP_REGEX.test(otpRaw)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_OTP', error: 'Verification code must be a 6-digit number.' },
    };
  }

  let targetEmail = '';
  if (verifiedUser) {
    // When authenticated, send strictly to the token owner's verified email;
    // ignore any client-supplied email/to address.
    targetEmail = verifiedUser.email;
  } else {
    const emailRaw = typeof body.email === 'string' ? body.email.trim() : '';
    if (!emailRaw || emailRaw.length > 254 || /[\r\n\0]/.test(emailRaw) || !EMAIL_REGEX.test(emailRaw)) {
      return {
        status: 400,
        body: { success: false, code: 'INVALID_EMAIL', error: 'A valid recipient email address is required.' },
      };
    }
    targetEmail = emailRaw.toLowerCase();
  }

  const clientIp = getClientIp(req);
  const ipLimit = verifiedUser ? MAX_AUTH_OTP_PER_IP : MAX_UNAUTH_OTP_PER_IP;
  const emailLimit = verifiedUser ? MAX_AUTH_OTP_PER_EMAIL : MAX_UNAUTH_OTP_PER_EMAIL;
  const scopePrefix = verifiedUser ? 'auth' : 'unauth';

  if (isRateLimited(`ip:otp:${scopePrefix}:${clientIp}`, ipLimit)) {
    return {
      status: 429,
      body: { success: false, code: 'RATE_LIMITED', error: 'Too many OTP requests. Please wait a few minutes.' },
    };
  }

  if (isRateLimited(`email:otp:${scopePrefix}:${targetEmail}`, emailLimit)) {
    return {
      status: 429,
      body: {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many verification codes sent to this email. Please wait before requesting another.',
      },
    };
  }

  const nameClean = stripControlChars(body.name, 80) || 'Operator';
  const { user, pass } = getSmtpConfig();
  if (!user || !pass) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'SMTP_NOT_CONFIGURED',
        error: 'Email delivery service is not configured on the server.',
      },
    };
  }

  const safeName = escapeHtml(nameClean);
  const safeOtp = escapeHtml(otpRaw);

  try {
    const transporter = createGmailTransporter(user, pass);
    await transporter.sendMail({
      from: `"Stock Mate" <${user}>`,
      to: targetEmail,
      replyTo: user,
      subject: `${otpRaw} is your Stock Mate verification code`,
      text: [
        `Hello ${nameClean},`,
        '',
        `Your Stock Mate 6-digit verification code is: ${otpRaw}`,
        'This code is valid for 5 minutes. Never share it with anyone.',
        '',
        'If you did not request this code, please ignore this message.',
      ].join('\n'),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; background: #f8fafc; color: #0f172a;">
          <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 28px;">
            <div style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #b45309; margin-bottom: 8px;">
              Stock Mate
            </div>
            <h2 style="margin: 0 0 12px; font-size: 20px; color: #0f172a;">Verification Code</h2>
            <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.5; color: #334155;">
              Hello ${safeName}, use the 6-digit verification code below to complete your security check:
            </p>
            <div style="background: #0f172a; color: #fbbf24; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 30px; font-weight: 800; letter-spacing: 0.25em; text-align: center; padding: 16px 20px; border-radius: 10px; margin-bottom: 18px;">
              ${safeOtp}
            </div>
            <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #64748b;">
              This code is valid for <strong>5 minutes</strong>. Never share it with anyone.
            </p>
          </div>
        </div>
      `,
    });
    if (isLoginFlow && verifiedUser && authProofSecret) {
      const { challenge, expiresAt } = createOtpChallenge(verifiedUser.uid, otpRaw, authProofSecret);
      // Never return the OTP in the response body
      return {
        status: 200,
        body: {
          success: true,
          provider: 'smtp',
          challenge,
          expiresAt,
        },
      };
    }
    return { status: 200, body: { success: true, provider: 'smtp' } };
  } catch (err: any) {
    console.error('[SMTP send-otp Error]', {
      code: err?.code || 'UNKNOWN',
      responseCode: err?.responseCode || 0,
    });
    return {
      status: 502,
      body: {
        success: false,
        code: 'SMTP_SEND_FAILED',
        error: formatSmtpError(err),
      },
    };
  }
}

export async function handleSendWelcomeRequest(
  req: IncomingMessage & { body?: any },
  parsedBody?: Record<string, any> | null
): Promise<JsonHttpResult> {
  if (!isAllowedOrigin(req)) {
    return {
      status: 403,
      body: { success: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' },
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
  if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
    return {
      status: 500,
      body: { success: false, code: 'AUTH_CONFIG_MISSING', error: 'Server authentication verification is unavailable.' },
    };
  }

  const verifiedUser = await verifyFirebaseIdToken(token, firebaseConfig.apiKey);
  if (!verifiedUser) {
    return {
      status: 401,
      body: { success: false, code: 'UNAUTHORIZED', error: 'Authentication token is invalid or expired.' },
    };
  }

  const roleCheck = await verifyAdminCallerViaFirestore(
    verifiedUser,
    token,
    firebaseConfig.projectId,
    firebaseConfig.databaseId
  );
  if (roleCheck === 'unauthorized') {
    return {
      status: 401,
      body: { success: false, code: 'UNAUTHORIZED', error: 'Authentication token is invalid or expired.' },
    };
  }
  if (roleCheck === 'forbidden') {
    return {
      status: 403,
      body: { success: false, code: 'FORBIDDEN', error: 'Only active admins can send approval welcome emails.' },
    };
  }
  if (roleCheck === 'error') {
    return {
      status: 503,
      body: { success: false, code: 'AUTH_CHECK_UNAVAILABLE', error: 'Could not verify administrator permissions.' },
    };
  }

  const clientIp = getClientIp(req);
  if (
    isRateLimited(`uid:welcome:${verifiedUser.uid}`, MAX_WELCOME_PER_UID) ||
    isRateLimited(`ip:welcome:${clientIp}`, MAX_WELCOME_PER_IP)
  ) {
    return {
      status: 429,
      body: { success: false, code: 'RATE_LIMITED', error: 'Too many welcome email requests. Please wait a few minutes.' },
    };
  }

  const body = parsedBody !== undefined ? parsedBody : await readJsonBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_BODY', error: 'Invalid JSON request payload.' },
    };
  }

  if (body.name !== undefined && typeof body.name !== 'string') {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_NAME', error: 'Recipient name must be text.' },
    };
  }

  const emailRaw = typeof body.email === 'string' ? body.email.trim() : '';
  const employeeIdClean = stripControlChars(body.employeeId, 40);
  const nameClean = stripControlChars(body.name, 80) || 'Employee';

  if (!emailRaw || emailRaw.length > 254 || /[\r\n\0]/.test(emailRaw) || !EMAIL_REGEX.test(emailRaw)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_EMAIL', error: 'A valid recipient email address is required.' },
    };
  }
  if (!employeeIdClean) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_EMPLOYEE_ID', error: 'Employee ID is required.' },
    };
  }

  // Always derive login link from server configuration; ignore any client loginUrl.
  const safeLoginUrl = getServerPublicAppUrl();

  const { user, pass } = getSmtpConfig();
  if (!user || !pass) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'SMTP_NOT_CONFIGURED',
        error: 'Email delivery service is not configured on the server.',
      },
    };
  }

  const safeName = escapeHtml(nameClean);
  const safeEmployeeId = escapeHtml(employeeIdClean);
  const safeHref = escapeHtml(safeLoginUrl);

  try {
    const transporter = createGmailTransporter(user, pass);
    await transporter.sendMail({
      from: `"Stock Mate" <${user}>`,
      to: emailRaw.toLowerCase(),
      replyTo: user,
      subject: 'Welcome to Stock Mate!',
      text: [
        `Hello ${nameClean},`,
        '',
        `Your account has been approved! Your Employee ID is ${employeeIdClean}. You can now log in.`,
        safeLoginUrl ? `Login URL: ${safeLoginUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; background: #f8fafc; color: #0f172a;">
          <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 28px;">
            <div style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #b45309; margin-bottom: 8px;">
              Stock Mate
            </div>
            <h2 style="margin: 0 0 12px; font-size: 20px; color: #0f172a;">Account Approved</h2>
            <p style="margin: 0 0 14px; font-size: 14px; line-height: 1.5; color: #334155;">
              Hello ${safeName}, your employee console access has been approved.
            </p>
            <div style="background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px 16px; margin-bottom: 16px;">
              <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #64748b; font-weight: 700;">Employee ID</div>
              <div style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 18px; font-weight: 800; color: #0f172a; margin-top: 2px;">${safeEmployeeId}</div>
            </div>
            ${
              safeHref
                ? `<a href="${safeHref}" style="display: inline-block; background: #0f172a; color: #ffffff; text-decoration: none; font-size: 13px; font-weight: 700; padding: 10px 18px; border-radius: 8px;">Sign In to Console</a>`
                : ''
            }
          </div>
        </div>
      `,
    });
    return { status: 200, body: { success: true, provider: 'smtp' } };
  } catch (err: any) {
    console.error('[SMTP send-welcome Error]', {
      code: err?.code || 'UNKNOWN',
      responseCode: err?.responseCode || 0,
    });
    return {
      status: 502,
      body: {
        success: false,
        code: 'SMTP_SEND_FAILED',
        error: formatSmtpError(err),
      },
    };
  }
}
