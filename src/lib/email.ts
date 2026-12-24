export interface EmailSendResult {
  success: boolean;
  error?: string;
}

async function postServerEmailEndpoint(
  url: string,
  payload: Record<string, string>,
  fallbackError: string
): Promise<EmailSendResult> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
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
      return { success: true };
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

/**
 * Sends an OTP verification email via server-side Gmail SMTP (/api/email/send-otp).
 */
export async function sendOTPEmail(
  email: string,
  otp: string,
  name: string = 'User'
): Promise<EmailSendResult> {
  const cleanEmail = (email || '').trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    console.warn('[Email Warning] Aborting sendOTPEmail: recipient email is invalid.');
    return { success: false, error: 'A valid recipient email address is required.' };
  }
  const cleanName = (name || 'User').trim() || 'User';

  return postServerEmailEndpoint(
    '/api/email/send-otp',
    {
      email: cleanEmail,
      otp: String(otp || '').trim(),
      name: cleanName,
    },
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
  const loginUrl = typeof window !== 'undefined' ? window.location.origin : '';

  return postServerEmailEndpoint(
    '/api/email/send-welcome',
    {
      email: cleanEmail,
      employeeId: String(employeeId || '').trim(),
      name: cleanName,
      loginUrl,
    },
    'Could not send welcome email.'
  );
}
