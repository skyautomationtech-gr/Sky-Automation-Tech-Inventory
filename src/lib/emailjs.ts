import { EMAILJS_CONFIG } from '../config/emailjs';

const DEFAULT_REPLY_TO = 'skyautomationtech@gmail.com';

export interface EmailSendResult {
  success: boolean;
  error?: string;
}

async function tryServerEmailEndpoint(
  url: string,
  payload: Record<string, string>
): Promise<{ handled: boolean; success: boolean; retryFallback: boolean; error?: string }> {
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
        handled: false,
        success: false,
        retryFallback: true,
        error: `Email API route returned HTML instead of JSON (HTTP ${response.status}) — redeploy the latest /api functions and set SMTP_APP_PASSWORD in Vercel Environment Variables.`,
      };
    }

    const data = await response.json().catch(() => null);
    if (response.ok && data?.success) {
      return { handled: true, success: true, retryFallback: false };
    }

    const errMsg = typeof data?.error === 'string' && data.error.trim() ? data.error.trim() : `Server email error (${response.status})`;
    const code = typeof data?.code === 'string' ? data.code : '';

    // Do not retry EmailJS if the request itself was invalid or rate-limited
    if (response.status === 400 || response.status === 403 || response.status === 429) {
      return { handled: true, success: false, retryFallback: false, error: errMsg };
    }

    // 503 SMTP_NOT_CONFIGURED or 502 SMTP_SEND_FAILED: keep error text and try EmailJS fallback
    return {
      handled: true,
      success: false,
      retryFallback: true,
      error: code === 'SMTP_NOT_CONFIGURED' ? 'SMTP_APP_PASSWORD is not configured in server Secrets.' : errMsg,
    };
  } catch {
    // Network / offline / native Capacitor runtime without local Node API
    return { handled: false, success: false, retryFallback: true };
  }
}

/**
 * Sends an OTP verification email via server-side Gmail SMTP first,
 * falling back to EmailJS if SMTP is not configured or unavailable.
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

  const smtpAttempt = await tryServerEmailEndpoint('/api/email/send-otp', {
    email: cleanEmail,
    otp: String(otp || '').trim(),
    name: cleanName,
  });

  if (smtpAttempt.success) {
    return { success: true };
  }
  if (!smtpAttempt.retryFallback) {
    return { success: false, error: smtpAttempt.error || 'Could not send verification email.' };
  }

  // Fallback to EmailJS
  try {
    const response = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        service_id: EMAILJS_CONFIG.SERVICE_ID,
        template_id: EMAILJS_CONFIG.OTP_TEMPLATE_ID,
        user_id: EMAILJS_CONFIG.PUBLIC_KEY,
        template_params: {
          to_name: cleanName,
          name: cleanName,
          user_name: cleanName,
          recipient_name: cleanName,
          to_email: cleanEmail,
          email: cleanEmail,
          to: cleanEmail,
          recipient: cleanEmail,
          recipient_email: cleanEmail,
          user_email: cleanEmail,
          userEmail: cleanEmail,
          mail: cleanEmail,
          client_email: cleanEmail,
          applicant_email: cleanEmail,
          employee_email: cleanEmail,
          otp_code: otp,
          otp: otp,
          code: otp,
          passcode: otp,
          verification_code: otp,
          reply_to: DEFAULT_REPLY_TO,
        },
      }),
    });

    if (response.ok) {
      return { success: true };
    }

    const errText = (await response.text()).trim();
    console.warn('[EmailJS Fallback Notice]', errText);
    const mergedError = smtpAttempt.error
      ? `Email delivery failed: ${smtpAttempt.error} (EmailJS fallback returned ${response.status}: ${errText || 'error'})`
      : `EmailJS API Error (${response.status}): ${errText || 'Could not send email'}`;
    return { success: false, error: mergedError };
  } catch (err: any) {
    console.warn('[EmailJS Network/System Notice]', err);
    const fallbackErr = err?.message || 'Network error';
    const mergedError = smtpAttempt.error
      ? `Email delivery failed: ${smtpAttempt.error} (${fallbackErr})`
      : `Could not reach email service: ${fallbackErr}`;
    return { success: false, error: mergedError };
  }
}

/**
 * Sends a welcome approval confirmation email to a newly approved employee
 * via server-side Gmail SMTP first, falling back to EmailJS.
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

  const smtpAttempt = await tryServerEmailEndpoint('/api/email/send-welcome', {
    email: cleanEmail,
    employeeId: String(employeeId || '').trim(),
    name: cleanName,
    loginUrl,
  });

  if (smtpAttempt.success) {
    return { success: true };
  }
  if (!smtpAttempt.retryFallback) {
    return { success: false, error: smtpAttempt.error || 'Could not send welcome email.' };
  }

  try {
    const emailSubject = 'Welcome to Sky Automation Tech!';
    const emailBody = `Your account has been approved! Your Employee ID is ${employeeId}. You can now log in.`;

    const response = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        service_id: EMAILJS_CONFIG.SERVICE_ID,
        template_id: EMAILJS_CONFIG.WELCOME_TEMPLATE_ID,
        user_id: EMAILJS_CONFIG.PUBLIC_KEY,
        template_params: {
          to_name: cleanName,
          name: cleanName,
          user_name: cleanName,
          recipient_name: cleanName,
          to_email: cleanEmail,
          email: cleanEmail,
          to: cleanEmail,
          recipient: cleanEmail,
          recipient_email: cleanEmail,
          user_email: cleanEmail,
          userEmail: cleanEmail,
          mail: cleanEmail,
          client_email: cleanEmail,
          applicant_email: cleanEmail,
          employee_email: cleanEmail,
          email_subject: emailSubject,
          subject: emailSubject,
          email_body: emailBody,
          message: emailBody,
          body: emailBody,
          employee_id: employeeId,
          employeeId: employeeId,
          login_url: loginUrl,
          reply_to: DEFAULT_REPLY_TO,
        },
      }),
    });

    if (response.ok) {
      return { success: true };
    }

    const errText = (await response.text()).trim();
    console.warn('[EmailJS Welcome Fallback Notice]', errText);
    return {
      success: false,
      error: smtpAttempt.error ? `${smtpAttempt.error} (EmailJS: ${errText})` : errText,
    };
  } catch (err: any) {
    console.warn('[EmailJS Welcome Network/System Notice]', err);
    return {
      success: false,
      error: smtpAttempt.error || err?.message || 'Network error',
    };
  }
}
