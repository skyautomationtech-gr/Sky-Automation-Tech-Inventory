import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleSendOtpRequest, sendJson } from '../_smtp';

export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { success: false, error: 'Method not allowed' });
    return;
  }
  const result = await handleSendOtpRequest(req);
  sendJson(res, result.status, result.body);
}
