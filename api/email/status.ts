import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleEmailStatus, sendJson } from '../_smtp.js';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }
    const result = handleEmailStatus();
    sendJson(res, result.status, result.body);
  } catch (err: any) {
    console.error('[api/email/status] Unhandled error:', err);
    sendJson(res, 500, {
      ok: false,
      error: err?.message ? String(err.message).slice(0, 200) : 'Internal status check error',
    });
  }
}
