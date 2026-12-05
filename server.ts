import express, { type Request, type Response } from "express";
import nodemailer from "nodemailer";
import path from "path";
import { createServer as createViteServer } from "vite";

const DEFAULT_SMTP_USER = "skyautomationtech@gmail.com";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_REGEX = /^\d{6}$/;

// In-memory sliding-window rate limiter (per IP & per recipient)
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_IP = 15;
const MAX_REQUESTS_PER_EMAIL = 6;
const rateBuckets = new Map<string, number[]>();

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

function getClientIp(req: Request): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripControlChars(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\r\n\0\x00-\x1f\x7f]/g, " ").trim().slice(0, maxLen);
}

function getSmtpConfig() {
  const user = (process.env.SMTP_USER || process.env.GMAIL_USER || DEFAULT_SMTP_USER).trim();
  const rawPass = process.env.SMTP_APP_PASSWORD || process.env.GMAIL_APP_PASSWORD || "";
  const pass = rawPass.replace(/\s+/g, "").trim();
  return { user, pass };
}

function isAllowedOrigin(req: Request): boolean {
  const reqHost = (req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
  const origin = req.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return Boolean(reqHost && originHost === reqHost);
    } catch {
      return false;
    }
  }
  const referer = req.get("referer");
  if (referer) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      return Boolean(reqHost && refHost === reqHost);
    } catch {
      return false;
    }
  }
  return req.get("x-requested-with") === "XMLHttpRequest";
}

function createGmailTransporter(user: string, pass: string) {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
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
  const code = String(err?.code || "").toUpperCase();
  const respCode = Number(err?.responseCode || 0);
  if (code === "EAUTH" || respCode === 535 || respCode === 534) {
    return "Gmail rejected SMTP login. Check SMTP_USER and SMTP_APP_PASSWORD in Secrets.";
  }
  if (code === "ETIMEDOUT" || code === "ESOCKET" || code === "ECONNECTION") {
    return "Could not connect to Gmail SMTP server (smtp.gmail.com:465).";
  }
  const msg = typeof err?.message === "string" ? err.message : "Unknown SMTP error";
  return msg.slice(0, 220);
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use("/api", express.json({ limit: "32kb" }));

  app.get("/api/email/status", (_req: Request, res: Response) => {
    const { user, pass } = getSmtpConfig();
    res.json({
      ok: true,
      smtpConfigured: Boolean(user && pass),
    });
  });

  app.post("/api/email/send-otp", async (req: Request, res: Response) => {
    if (!isAllowedOrigin(req)) {
      res.status(403).json({ success: false, code: "FORBIDDEN_ORIGIN", error: "Cross-origin requests are not allowed." });
      return;
    }

    const clientIp = getClientIp(req);
    if (isRateLimited(`ip:otp:${clientIp}`, MAX_REQUESTS_PER_IP)) {
      res.status(429).json({ success: false, code: "RATE_LIMITED", error: "Too many OTP requests. Please wait a few minutes." });
      return;
    }

    const emailRaw = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    const otpRaw = typeof req.body?.otp === "string" ? req.body.otp.trim() : "";
    const nameClean = stripControlChars(req.body?.name, 80) || "Operator";

    if (!emailRaw || emailRaw.length > 254 || /[\r\n]/.test(emailRaw) || !EMAIL_REGEX.test(emailRaw)) {
      res.status(400).json({ success: false, code: "INVALID_EMAIL", error: "A valid recipient email address is required." });
      return;
    }
    if (!OTP_REGEX.test(otpRaw)) {
      res.status(400).json({ success: false, code: "INVALID_OTP", error: "Verification code must be a 6-digit number." });
      return;
    }

    const normalizedEmail = emailRaw.toLowerCase();
    if (isRateLimited(`email:otp:${normalizedEmail}`, MAX_REQUESTS_PER_EMAIL)) {
      res.status(429).json({
        success: false,
        code: "RATE_LIMITED",
        error: "Too many verification codes sent to this email. Please wait before requesting another.",
      });
      return;
    }

    const { user, pass } = getSmtpConfig();
    if (!user || !pass) {
      res.status(503).json({
        success: false,
        code: "SMTP_NOT_CONFIGURED",
        error: "Gmail SMTP App Password (SMTP_APP_PASSWORD) is not configured in server Secrets.",
      });
      return;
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
          "",
          `Your Sky Automation Tech 6-digit verification code is: ${otpRaw}`,
          "This code expires in 5 minutes. Do not share it with anyone.",
          "",
          "If you did not request this code, please ignore this message.",
        ].join("\n"),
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
      res.json({ success: true, provider: "smtp" });
    } catch (err: any) {
      console.error("[SMTP send-otp Error]", err?.code || err?.message || err);
      res.status(502).json({
        success: false,
        code: "SMTP_SEND_FAILED",
        error: formatSmtpError(err),
      });
    }
  });

  app.post("/api/email/send-welcome", async (req: Request, res: Response) => {
    if (!isAllowedOrigin(req)) {
      res.status(403).json({ success: false, code: "FORBIDDEN_ORIGIN", error: "Cross-origin requests are not allowed." });
      return;
    }

    const clientIp = getClientIp(req);
    if (isRateLimited(`ip:welcome:${clientIp}`, MAX_REQUESTS_PER_IP)) {
      res.status(429).json({ success: false, code: "RATE_LIMITED", error: "Too many welcome email requests. Please wait a few minutes." });
      return;
    }

    const emailRaw = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    const employeeIdClean = stripControlChars(req.body?.employeeId, 40);
    const nameClean = stripControlChars(req.body?.name, 80) || "Employee";
    const loginUrlRaw = stripControlChars(req.body?.loginUrl, 300);
    const safeLoginUrl = /^https?:\/\//i.test(loginUrlRaw) ? loginUrlRaw : "";

    if (!emailRaw || emailRaw.length > 254 || /[\r\n]/.test(emailRaw) || !EMAIL_REGEX.test(emailRaw)) {
      res.status(400).json({ success: false, code: "INVALID_EMAIL", error: "A valid recipient email address is required." });
      return;
    }
    if (!employeeIdClean) {
      res.status(400).json({ success: false, code: "INVALID_EMPLOYEE_ID", error: "Employee ID is required." });
      return;
    }

    const { user, pass } = getSmtpConfig();
    if (!user || !pass) {
      res.status(503).json({
        success: false,
        code: "SMTP_NOT_CONFIGURED",
        error: "Gmail SMTP App Password (SMTP_APP_PASSWORD) is not configured in server Secrets.",
      });
      return;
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
        subject: "Welcome to Sky Automation Tech!",
        text: [
          `Hello ${nameClean},`,
          "",
          `Your account has been approved! Your Employee ID is ${employeeIdClean}. You can now log in.`,
          safeLoginUrl ? `Login URL: ${safeLoginUrl}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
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
                  : ""
              }
            </div>
          </div>
        `,
      });
      res.json({ success: true, provider: "smtp" });
    } catch (err: any) {
      console.error("[SMTP send-welcome Error]", err?.code || err?.message || err);
      res.status(502).json({
        success: false,
        code: "SMTP_SEND_FAILED",
        error: formatSmtpError(err),
      });
    }
  });

  app.all("/api/*", (_req: Request, res: Response) => {
    res.status(404).json({ error: "API route not found" });
  });

  // Vite middleware for development; static SPA serving for production preview
  if (process.env.NODE_ENV !== "production") {
    const isHmrDisabled = process.env.DISABLE_HMR === "true";
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: isHmrDisabled ? false : undefined,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
