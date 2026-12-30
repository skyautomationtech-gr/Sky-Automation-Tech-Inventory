import type { IncomingMessage, ServerResponse } from 'node:http';
import { applyCorsHeaders, handleEmailStatus, sendJson } from '../_smtp.js';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const corsAllowed = applyCorsHeaders(req, res, 'GET, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.setHeader('Allow', 'GET, OPTIONS');
      if (!corsAllowed) {
        sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' });
        return;
      }
      sendJson(res, 204, {});
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET, OPTIONS');
      sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' });
      return;
    }
    if (!corsAllowed) {
      sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' });
      return;
    }
    const result = handleEmailStatus();
    sendJson(res, result.status, result.body);
  } catch (err: any) {
    console.error('[api/email/status] Unhandled error:', { code: err?.code || 'INTERNAL_ERROR' });
    sendJson(res, 500, {
      ok: false,
      error: 'Internal status check error',
    });
  }
}
