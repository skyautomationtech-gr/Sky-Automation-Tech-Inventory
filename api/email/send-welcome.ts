import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleSendWelcomeRequest, sendJson } from '../_smtp';

export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { success: false, error: 'Method not allowed' });
    return;
  }
  const result = await handleSendWelcomeRequest(req);
  sendJson(res, result.status, result.body);
}
