import type { IncomingMessage, ServerResponse } from 'node:http';
import { applyCorsHeaders, sendJson } from '../_smtp.js';
import { handleCheckProofRequest } from '../_authProof.js';

export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  try {
    const corsAllowed = applyCorsHeaders(req, res, 'POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.setHeader('Allow', 'POST, OPTIONS');
      if (!corsAllowed) {
        sendJson(res, 403, { valid: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' });
        return;
      }
      sendJson(res, 204, {});
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      sendJson(res, 405, { valid: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' });
      return;
    }
    if (!corsAllowed) {
      sendJson(res, 403, { valid: false, code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin requests are not allowed.' });
      return;
    }
    const result = await handleCheckProofRequest(req);
    sendJson(res, result.status, result.body);
  } catch (err: any) {
    console.error('[api/auth/check-proof] Unhandled error:', { code: err?.code || 'INTERNAL_ERROR' });
    sendJson(res, 500, {
      valid: false,
      code: 'INTERNAL_ERROR',
      error: 'Internal verification server error',
    });
  }
}
