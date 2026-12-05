import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleEmailStatus, sendJson } from '../_smtp';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const result = handleEmailStatus();
  sendJson(res, result.status, result.body);
}
