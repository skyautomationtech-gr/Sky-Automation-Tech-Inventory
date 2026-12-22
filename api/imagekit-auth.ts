import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleImageKitAuthRequest, sendImageKitJson } from './_imagekit.js';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method === 'OPTIONS') {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      sendImageKitJson(res, 204, {});
      return;
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      sendImageKitJson(res, 405, {
        ok: false,
        code: 'METHOD_NOT_ALLOWED',
        error: 'Method not allowed',
      });
      return;
    }

    const result = await handleImageKitAuthRequest(req);
    sendImageKitJson(res, result.status, result.body);
  } catch {
    sendImageKitJson(res, 500, {
      ok: false,
      code: 'INTERNAL_ERROR',
      error: 'Internal image upload auth error.',
    });
  }
}
