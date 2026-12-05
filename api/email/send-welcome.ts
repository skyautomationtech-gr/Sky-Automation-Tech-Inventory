import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleSendWelcomeRequest, sendJson } from '../_smtp.js';

export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  try {
    if (req.method === 'OPTIONS') {
      res.setHeader('Allow', 'POST, OPTIONS');
      sendJson(res, 204, {});
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      sendJson(res, 405, { success: false, error: 'Method not allowed' });
      return;
    }
    const result = await handleSendWelcomeRequest(req);
    sendJson(res, result.status, result.body);
  } catch (err: any) {
    console.error('[api/email/send-welcome] Unhandled error:', err);
    sendJson(res, 500, {
      success: false,
      code: 'INTERNAL_ERROR',
      error: err?.message ? String(err.message).slice(0, 200) : 'Internal email server error',
    });
  }
}
