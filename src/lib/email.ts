import { auth } from '../firebase/config';

export interface EmailSendResult {
  success: boolean;
  error?: string;
  challenge?: string;
  expiresAt?: number;
}

export type OtpEmailFlow = 'login' | 'signup' | 'forgot_password';

async function getOptionalAuthHeaders(): Promise<Record<string, string>> {
  const currentUser = auth?.currentUser;
  if (!currentUser || typeof currentUser.getIdToken !== 'function') {
    return {};
  }
  try {
    const idToken = await currentUser.getIdToken();
    return idToken ? { Authorization: `Bearer ${idToken}` } : {};
  } catch {
    return {};
  }
}

async function postServerEmailEndpoint(
  url: string,
  payload: Record<string, string>,
  fallbackError: string
): Promise<EmailSendResult> {
  try {
    const authHeaders = await getOptionalAuthHeaders();
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...authHeaders,
      },
      body: JSON.stringify(payload),
    });

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        success: false,
        error: `Email API route returned unexpected response (HTTP ${response.status}). Check server SMTP configuration.`,
      };
    }

    const data = await response.json().catch(() => null);
    if (response.ok && data?.success) {
      return {
        success: true,
        ...(typeof data.challenge === 'string' && data.challenge
          ? { challenge: data.challenge }
          : {}),
        ...(typeof data.expiresAt === 'number' && Number.isFinite(data.expiresAt)
          ? { expiresAt: data.expiresAt }
          : {}),
      };
    }

    const code = typeof data?.code === 'string' ? data.code : '';
    const errMsg =
      typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : `Server email error (${response.status})`;

    return {
      success: false,
      error:
        code === 'SMTP_NOT_CONFIGURED'
          ? 'SMTP_APP_PASSWORD is not configured on the server.'
          : errMsg || fallbackError,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message ? `Could not reach email service: ${err.message}` : fallbackError,
    };
  }
}

const inFlightLoginOtpRequests = new Map<string, Promise<EmailSendResult>>();

export function resetLoginOtpInFlightForTests(): void {
  inFlightLoginOtpRequests.clear();
}

/**
 * Sends an OTP verification email via server-side Gmail SMTP (/api/email/send-otp).
 * For `flow: 'login'`, enforces a client-side in-flight guard so concurrent duplicate calls
 * for the same email share one request instead of sending two competing OTP codes/challenges.
 */
export async function sendOTPEmail(
  email: string,
  otp: string,
  name: string = 'User',
  options?: { flow?: OtpEmailFlow }
): Promise<EmailSendResult> {
  const cleanEmail = (email || '').trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    console.warn('[Email Warning] Aborting sendOTPEmail: recipient email is invalid.');
    return { success: false, error: 'A valid recipient email address is required.' };
  }
  const cleanName = (name || 'User').trim() || 'User';

  const payload: Record<string, string> = {
    email: cleanEmail,
    name: cleanName,
  };
  if (options?.flow === 'login') {
    payload.flow = 'login';
    const inFlightKey = cleanEmail.toLowerCase();
    const existing = inFlightLoginOtpRequests.get(inFlightKey);
    if (existing) {
      return existing;
    }
    const reqPromise = postServerEmailEndpoint(
      '/api/email/send-otp',
      payload,
      'Could not send verification email.'
    ).finally(() => {
      if (inFlightLoginOtpRequests.get(inFlightKey) === reqPromise) {
        inFlightLoginOtpRequests.delete(inFlightKey);
      }
    });
    inFlightLoginOtpRequests.set(inFlightKey, reqPromise);
    return reqPromise;
  }

  payload.otp = String(otp || '').trim();
  if (options?.flow) {
    payload.flow = options.flow;
  }

  return postServerEmailEndpoint(
    '/api/email/send-otp',
    payload,
    'Could not send verification email.'
  );
}

/**
 * Sends a welcome approval confirmation email to a newly approved employee
 * via server-side Gmail SMTP (/api/email/send-welcome).
 */
export async function sendWelcomeEmail(
  email: string,
  employeeId: string,
  name: string = 'Employee'
): Promise<EmailSendResult> {
  const cleanEmail = (email || '').trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    console.warn('[Email Warning] Aborting sendWelcomeEmail: recipient email is invalid.');
    return { success: false, error: 'A valid recipient email address is required.' };
  }
  const cleanName = (name || 'Employee').trim() || 'Employee';

  return postServerEmailEndpoint(
    '/api/email/send-welcome',
    {
      email: cleanEmail,
      employeeId: String(employeeId || '').trim(),
      name: cleanName,
    },
    'Could not send welcome email.'
  );
}
