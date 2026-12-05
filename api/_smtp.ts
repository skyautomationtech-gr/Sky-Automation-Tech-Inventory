import type { IncomingMessage, ServerResponse } from 'node:http';
import nodemailer from 'nodemailer';

const DEFAULT_SMTP_USER = 'skyautomationtech@gmail.com';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_REGEX = /^\d{6}$/;

const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_IP = 15;
const MAX_REQUESTS_PER_EMAIL = 6;
const MAX_BODY_BYTES = 32 * 1024;
const rateBuckets = new Map<string, number[]>();

export interface JsonHttpResult {
  status: number;
  body: Record<string, any>;
}

function getHeader(req: IncomingMessage, name: string): string {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0] || '';
  return typeof val === 'string' ? val : '';
}

function isRateLimited(bucketKey: string, maxRequests: number): boolean {
  const now = Date.now();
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

function getClientIp(req: IncomingMessage): string {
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

function isAllowedOrigin(req: IncomingMessage): boolean {
  const hostCandidates = [
    getHeader(req, 'x-forwarded-host'),
    getHeader(req, 'host'),
  ]
    .flatMap((v) => v.split(','))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  const origin = getHeader(req, 'origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return Boolean(hostCandidates.length > 0 && hostCandidates.includes(originHost));
    } catch {
      return false;
    }
  }

  const referer = getHeader(req, 'referer');
  if (referer) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      return Boolean(hostCandidates.length > 0 && hostCandidates.includes(refHost));
    } catch {
      return false;
    }
  }

  return getHeader(req, 'x-requested-with') === 'XMLHttpRequest';
}

function createGmailTransporter(user: string, pass: string) {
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
    return 'Gmail rejected SMTP login. Check SMTP_USER and SMTP_APP_PASSWORD in Environment Variables / Secrets.';
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION') {
    return 'Could not connect to Gmail SMTP server (smtp.gmail.com:465).';
  }
  const msg = typeof err?.message === 'string' ? err.message : 'Unknown SMTP error';
  return msg.slice(0, 220);
}

export async function readJsonBody(req: IncomingMessage & { body?: any }): Promise<Record<string, any> | null> {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body as Record<string, any>;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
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
        resolve(raw ? JSON.parse(raw) : {});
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
  res.end(JSON.stringify(payload));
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

  const clientIp = getClientIp(req);
  if (isRateLimited(`ip:otp:${clientIp}`, MAX_REQUESTS_PER_IP)) {
    return {
      status: 429,
      body: { success: false, code: 'RATE_LIMITED', error: 'Too many OTP requests. Please wait a few minutes.' },
    };
  }

  const body = parsedBody !== undefined ? parsedBody : await readJsonBody(req);
  if (!body || typeof body !== 'object') {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_BODY', error: 'Invalid JSON request payload.' },
    };
  }

  const emailRaw = typeof body.email === 'string' ? body.email.trim() : '';
  const otpRaw = typeof body.otp === 'string' ? body.otp.trim() : '';
  const nameClean = stripControlChars(body.name, 80) || 'Operator';

  if (!emailRaw || emailRaw.length > 254 || /[\r\n]/.test(emailRaw) || !EMAIL_REGEX.test(emailRaw)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_EMAIL', error: 'A valid recipient email address is required.' },
    };
  }
  if (!OTP_REGEX.test(otpRaw)) {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_OTP', error: 'Verification code must be a 6-digit number.' },
    };
  }

  const normalizedEmail = emailRaw.toLowerCase();
  if (isRateLimited(`email:otp:${normalizedEmail}`, MAX_REQUESTS_PER_EMAIL)) {
    return {
      status: 429,
      body: {
        success: false,
        code: 'RATE_LIMITED',
        error: 'Too many verification codes sent to this email. Please wait before requesting another.',
      },
    };
  }

  const { user, pass } = getSmtpConfig();
  if (!user || !pass) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'SMTP_NOT_CONFIGURED',
        error: 'Gmail SMTP App Password (SMTP_APP_PASSWORD) is not configured in server/Vercel Environment Variables.',
      },
    };
  }

  const safeName = escapeHtml(nameClean);
  const safeOtp = escapeHtml(otpRaw);

  try {
    const transporter = createGmailTransporter(user, pass);
    await transporter.sendMail({
      from: `"Sky Automation Tech" <${user}>`,
      to: emailRaw,
      replyTo: user,
      subject: `${otpRaw} is your Sky Automation Tech verification code`,
      text: [
        `Hello ${nameClean},`,
        '',
        `Your Sky Automation Tech 6-digit verification code is: ${otpRaw}`,
        'This code expires in 5 minutes. Do not share it with anyone.',
        '',
        'If you did not request this code, please ignore this message.',
      ].join('\n'),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; background: #f8fafc; color: #0f172a;">
          <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 28px;">
            <div style="font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #b45309; margin-bottom: 8px;">
              Sky Automation Tech
            </div>
            <h2 style="margin: 0 0 12px; font-size: 20px; color: #0f172a;">Verification Code</h2>
            <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.5; color: #334155;">
              Hello ${safeName}, use the 6-digit verification code below to complete your security check:
            </p>
            <div style="background: #0f172a; color: #fbbf24; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 30px; font-weight: 800; letter-spacing: 0.25em; text-align: center; padding: 16px 20px; border-radius: 10px; margin-bottom: 18px;">
              ${safeOtp}
            </div>
            <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #64748b;">
              This code is valid for <strong>5 minutes</strong> and for a single verification attempt. Never share it with anyone.
            </p>
          </div>
        </div>
      `,
    });
    return { status: 200, body: { success: true, provider: 'smtp' } };
  } catch (err: any) {
    console.error('[SMTP send-otp Error]', err?.code || err?.message || err);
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

  const clientIp = getClientIp(req);
  if (isRateLimited(`ip:welcome:${clientIp}`, MAX_REQUESTS_PER_IP)) {
    return {
      status: 429,
      body: { success: false, code: 'RATE_LIMITED', error: 'Too many welcome email requests. Please wait a few minutes.' },
    };
  }

  const body = parsedBody !== undefined ? parsedBody : await readJsonBody(req);
  if (!body || typeof body !== 'object') {
    return {
      status: 400,
      body: { success: false, code: 'INVALID_BODY', error: 'Invalid JSON request payload.' },
    };
  }

  const emailRaw = typeof body.email === 'string' ? body.email.trim() : '';
  const employeeIdClean = stripControlChars(body.employeeId, 40);
  const nameClean = stripControlChars(body.name, 80) || 'Employee';
  const loginUrlRaw = stripControlChars(body.loginUrl, 300);
  const safeLoginUrl = /^https?:\/\//i.test(loginUrlRaw) ? loginUrlRaw : '';

  if (!emailRaw || emailRaw.length > 254 || /[\r\n]/.test(emailRaw) || !EMAIL_REGEX.test(emailRaw)) {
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

  const { user, pass } = getSmtpConfig();
  if (!user || !pass) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'SMTP_NOT_CONFIGURED',
        error: 'Gmail SMTP App Password (SMTP_APP_PASSWORD) is not configured in server/Vercel Environment Variables.',
      },
    };
  }

  const safeName = escapeHtml(nameClean);
  const safeEmployeeId = escapeHtml(employeeIdClean);
  const safeHref = escapeHtml(safeLoginUrl);

  try {
    const transporter = createGmailTransporter(user, pass);
    await transporter.sendMail({
      from: `"Sky Automation Tech" <${user}>`,
      to: emailRaw,
      replyTo: user,
      subject: 'Welcome to Sky Automation Tech!',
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
              Sky Automation Tech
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
    console.error('[SMTP send-welcome Error]', err?.code || err?.message || err);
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
