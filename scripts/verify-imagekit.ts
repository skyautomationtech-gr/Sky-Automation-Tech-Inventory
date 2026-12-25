import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import sharp from 'sharp';
import {
  __resetImageKitRateLimitForTest,
  __setImageKitAuthTestHooks,
  handleImageKitAuthRequest,
} from '../api/_imagekit';
import imageKitAuthHandler from '../api/imagekit-auth';
import { getImageUrl, imgUrl, isCloudinaryUrl, isImageKitUrl } from '../src/utils/imgUrl';
import {
  __setMediaUploadTestHooks,
  buildUniqueImageKitFileName,
  IMAGEKIT_FOLDERS,
  MediaUploadError,
  normalizeImageKitFolder,
  uploadImage,
} from '../src/utils/mediaUpload';

const MOCK_PRIVATE_KEY = 'private_test_super_secret_do_not_leak_987654';
const MOCK_PUBLIC_KEY = 'public_test_key_123456';
const MOCK_URL_ENDPOINT = 'https://ik.imagekit.io/sat_test_account';
const MOCK_FIREBASE_API_KEY = 'AIzaSyMockKeyForUnitTestsOnly';

function makeMockReq(method: string, headers: Record<string, string> = {}): IncomingMessage {
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v;
  }
  return {
    method,
    headers: normalized,
  } as unknown as IncomingMessage;
}

function makeMockRes() {
  const headers: Record<string, string> = {};
  let rawBody = '';
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    end(chunk?: string | Buffer) {
      if (chunk) rawBody += chunk.toString();
    },
  } as unknown as ServerResponse;

  return {
    res,
    headers,
    getRawBody: () => rawBody,
    getJson: () => (rawBody ? JSON.parse(rawBody) : null),
  };
}

async function setupSharpCanvasEnvironment() {
  class SharpBitmap {
    buffer: Buffer;
    width: number;
    height: number;
    constructor(buffer: Buffer, width: number, height: number) {
      this.buffer = buffer;
      this.width = width;
      this.height = height;
    }
    close() {}
  }

  (globalThis as any).createImageBitmap = async (file: Blob) => {
    const ab = await file.arrayBuffer();
    const buf = Buffer.from(ab);
    const meta = await sharp(buf).metadata();
    return new SharpBitmap(buf, meta.width || 100, meta.height || 100);
  };

  class SharpOffscreenCanvas {
    width: number;
    height: number;
    private drawnBitmap: SharpBitmap | null = null;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      const self = this;
      return {
        fillStyle: '#FFFFFF',
        fillRect() {},
        drawImage(bitmap: SharpBitmap) {
          self.drawnBitmap = bitmap;
        },
      };
    }
    async convertToBlob(opts: { type?: string; quality?: number } = {}): Promise<Blob> {
      const q = Math.max(1, Math.min(100, Math.round((opts.quality ?? 0.8) * 100)));
      const srcBuf = this.drawnBitmap
        ? this.drawnBitmap.buffer
        : await sharp({
            create: {
              width: this.width,
              height: this.height,
              channels: 3,
              background: { r: 210, g: 220, b: 230 },
            },
          })
            .png()
            .toBuffer();

      const pipeline = sharp(srcBuf)
        .flatten({ background: '#ffffff' })
        .resize(this.width, this.height, { fit: 'fill' });

      if (opts.type === 'image/webp') {
        const out = await pipeline.webp({ quality: q }).toBuffer();
        return new Blob([out], { type: 'image/webp' });
      }
      const out = await pipeline.jpeg({ quality: q }).toBuffer();
      return new Blob([out], { type: 'image/jpeg' });
    }
  }

  (globalThis as any).OffscreenCanvas = SharpOffscreenCanvas;
  (globalThis as any).document = {
    createElement(tag: string) {
      if (tag === 'canvas') {
        return {
          width: 2,
          height: 2,
          toDataURL(mime?: string) {
            return mime === 'image/webp'
              ? 'data:image/webp;base64,AA=='
              : 'data:image/jpeg;base64,AA==';
          },
        };
      }
      return {};
    },
  };
}

async function createLargeTestPhoto(width: number, height: number): Promise<File> {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 0x51a7beef;
  for (let i = 0; i < raw.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    raw[i] = seed & 0xff;
    if (i + 1 < raw.length) raw[i + 1] = (seed >>> 8) & 0xff;
    if (i + 2 < raw.length) raw[i + 2] = (seed >>> 16) & 0xff;
    if (i + 3 < raw.length) raw[i + 3] = (seed >>> 24) & 0xff;
  }
  const jpgBuf = await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
  // Intentionally include a customer phone number in the input filename to verify it is stripped
  return new File([jpgBuf], 'customer_01712345678_receipt.jpg', { type: 'image/jpeg' });
}

async function testAuthEndpoint() {
  console.log('1) Testing /api/imagekit-auth security, signature, no-Firestore, no-leak, & rate limit...');

  process.env.IMAGEKIT_PRIVATE_KEY = MOCK_PRIVATE_KEY;
  process.env.IMAGEKIT_PUBLIC_KEY = MOCK_PUBLIC_KEY;
  process.env.IMAGEKIT_URL_ENDPOINT = MOCK_URL_ENDPOINT;
  process.env.FIREBASE_API_KEY = MOCK_FIREBASE_API_KEY;

  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origWarn = console.warn;
  console.log = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
  };
  console.error = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
  };
  console.warn = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
  };

  let nowMs = 1_760_000_000_000;
  const calledUrls: string[] = [];

  try {
    __setImageKitAuthTestHooks({
      resetRateLimit: true,
      nowMs: () => nowMs,
      fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = String(input);
        calledUrls.push(urlStr);
        assert.ok(
          urlStr.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup'),
          `Expected Firebase Auth accounts:lookup, got ${urlStr}`
        );
        assert.ok(
          !urlStr.includes('firestore.googleapis.com'),
          'Auth endpoint must NEVER touch Firestore'
        );
        const parsed = JSON.parse(String(init?.body || '{}'));
        if (parsed.idToken === 'valid-token-user-a') {
          return new Response(
            JSON.stringify({ users: [{ localId: 'uid_user_a', disabled: false }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (parsed.idToken === 'valid-token-user-b') {
          return new Response(
            JSON.stringify({ users: [{ localId: 'uid_user_b', disabled: false }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (parsed.idToken === 'disabled-user-token') {
          return new Response(
            JSON.stringify({ users: [{ localId: 'uid_disabled', disabled: true }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: { message: 'INVALID_ID_TOKEN' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    // OPTIONS & disallowed method
    const optMock = makeMockRes();
    await imageKitAuthHandler(makeMockReq('OPTIONS'), optMock.res);
    assert.equal(optMock.res.statusCode, 204);

    const delMock = makeMockRes();
    await imageKitAuthHandler(makeMockReq('DELETE'), delMock.res);
    assert.equal(delMock.res.statusCode, 405);

    // Missing token -> 401
    const missingMock = makeMockRes();
    await imageKitAuthHandler(makeMockReq('GET'), missingMock.res);
    assert.equal(missingMock.res.statusCode, 401);
    assert.equal(missingMock.getJson()?.code, 'UNAUTHORIZED');

    // Malformed header -> 401
    const badHeader = await handleImageKitAuthRequest(
      makeMockReq('GET', { authorization: 'Basic abc123' })
    );
    assert.equal(badHeader.status, 401);

    // Invalid token -> 401
    const invalidRes = await handleImageKitAuthRequest(
      makeMockReq('GET', { authorization: 'Bearer bogus-token' })
    );
    assert.equal(invalidRes.status, 401);
    assert.equal(invalidRes.body.code, 'INVALID_TOKEN');

    // Disabled user token -> 401
    const disabledRes = await handleImageKitAuthRequest(
      makeMockReq('GET', { authorization: 'Bearer disabled-user-token' })
    );
    assert.equal(disabledRes.status, 401);

    // Valid token -> 200 with HMAC-SHA1 signature and no private key leak
    const okMock = makeMockRes();
    await imageKitAuthHandler(
      makeMockReq('GET', { authorization: 'Bearer valid-token-user-a' }),
      okMock.res
    );
    assert.equal(okMock.res.statusCode, 200);
    assert.equal(okMock.headers['cache-control'], 'no-store');
    const rawOk = okMock.getRawBody();
    assert.ok(!rawOk.includes(MOCK_PRIVATE_KEY), 'Response MUST NEVER contain IMAGEKIT_PRIVATE_KEY');

    const payload = okMock.getJson();
    assert.equal(payload.publicKey, MOCK_PUBLIC_KEY);
    assert.equal(payload.urlEndpoint, MOCK_URL_ENDPOINT);
    assert.ok(typeof payload.token === 'string' && payload.token.length >= 16);
    assert.ok(Number.isFinite(payload.expire) && payload.expire > Math.floor(nowMs / 1000));

    const expectedSig = crypto
      .createHmac('sha1', MOCK_PRIVATE_KEY)
      .update(`${payload.token}${payload.expire}`)
      .digest('hex');
    assert.equal(payload.signature, expectedSig, 'Signature must match HMAC-SHA1(token + expire)');

    // Rate limit: 1 already used for user A; next 19 succeed (total 20), #21 returns 429
    for (let i = 2; i <= 20; i++) {
      const r = await handleImageKitAuthRequest(
        makeMockReq('POST', { authorization: 'Bearer valid-token-user-a' })
      );
      assert.equal(r.status, 200, `Request #${i} for user A should succeed`);
      assert.ok(!JSON.stringify(r.body).includes(MOCK_PRIVATE_KEY));
    }
    const limited = await handleImageKitAuthRequest(
      makeMockReq('POST', { authorization: 'Bearer valid-token-user-a' })
    );
    assert.equal(limited.status, 429, 'Request #21 within 60s for user A must be rate-limited');
    assert.equal(limited.body.code, 'RATE_LIMITED');

    // User B is independent and still allowed
    const userBRes = await handleImageKitAuthRequest(
      makeMockReq('GET', { authorization: 'Bearer valid-token-user-b' })
    );
    assert.equal(userBRes.status, 200);

    // Advance clock past 60s -> user A allowed again
    nowMs += 61_000;
    const afterReset = await handleImageKitAuthRequest(
      makeMockReq('GET', { authorization: 'Bearer valid-token-user-a' })
    );
    assert.equal(afterReset.status, 200);

    // Assert zero Firestore calls & zero private key logs
    assert.ok(calledUrls.length > 0);
    assert.ok(calledUrls.every((u) => !u.includes('firestore.googleapis.com')));
    assert.ok(
      capturedLogs.every((line) => !line.includes(MOCK_PRIVATE_KEY)),
      'IMAGEKIT_PRIVATE_KEY must NEVER be logged'
    );
  } finally {
    console.log = origLog;
    console.error = origErr;
    console.warn = origWarn;
    __resetImageKitRateLimitForTest();
    __setImageKitAuthTestHooks({ fetchImpl: null, nowMs: null, resetRateLimit: true });
  }

  console.log('   PASS: Auth rejects missing/invalid/disabled tokens, signs valid HMAC-SHA1, enforces 20/min/user rate limit, zero Firestore reads, zero private key leak.');
}

async function testUploadImageHelper() {
  console.log('2) Testing uploadImage(file, folder) compression, auth fetch, folders, filenames, offline & URL-only return...');
  await setupSharpCanvasEnvironment();

  const largePhoto = await createLargeTestPhoto(2400, 1800);
  const origFetch = globalThis.fetch;
  const origXhr = (globalThis as any).XMLHttpRequest;
  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const recordedUploads: Array<{
    url: string;
    folder: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    token: string;
    publicKey: string;
  }> = [];
  const authHeadersSeen: string[] = [];

  (globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = String(input);
    if (urlStr === '/api/imagekit-auth') {
      const hdrs = (init?.headers || {}) as Record<string, string>;
      authHeadersSeen.push(hdrs.Authorization || hdrs.authorization || '');
      return new Response(
        JSON.stringify({
          token: 'mock-tok-abc-123456',
          expire: Math.floor(Date.now() / 1000) + 600,
          signature: 'mock-sig-hex',
          publicKey: MOCK_PUBLIC_KEY,
          urlEndpoint: MOCK_URL_ENDPOINT,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`);
  };

  class MockImageKitXHR {
    upload: { onprogress: ((ev: any) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    status = 0;
    statusText = '';
    responseText = '';
    private targetUrl = '';

    open(_method: string, url: string) {
      this.targetUrl = url;
    }

    abort() {
      this.onabort?.();
    }

    send(formData: FormData) {
      const file = formData.get('file') as Blob;
      const folder = String(formData.get('folder') || '');
      const fileName = String(formData.get('fileName') || '');
      const token = String(formData.get('token') || '');
      const publicKey = String(formData.get('publicKey') || '');

      recordedUploads.push({
        url: this.targetUrl,
        folder,
        fileName,
        fileSize: file?.size || 0,
        mimeType: file?.type || '',
        token,
        publicKey,
      });

      setTimeout(() => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: Math.round((file?.size || 100) / 2), total: file?.size || 100 });
      }, 5);

      setTimeout(() => {
        this.status = 200;
        this.statusText = 'OK';
        this.responseText = JSON.stringify({
          url: `${MOCK_URL_ENDPOINT}${folder}/${fileName}`,
          fileId: 'file_mock_123',
        });
        this.onload?.();
      }, 15);
    }
  }

  (globalThis as any).XMLHttpRequest = MockImageKitXHR;
  __setMediaUploadTestHooks({
    getIdToken: async () => 'mock-firebase-id-token-xyz',
  });

  try {
    // Offline check
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });
    await assert.rejects(
      () => uploadImage(largePhoto, '/products'),
      (err: any) => err instanceof MediaUploadError && err.code === 'network/offline'
    );

    // Online upload test across all 6 folders
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });

    const phases: string[] = [];
    const progressValues: number[] = [];
    let metaSeen: { sizeBytes: number; originalSizeBytes: number; mimeType: string } | null = null;

    for (const folder of IMAGEKIT_FOLDERS) {
      const result = await uploadImage(largePhoto, folder, {
        onPhase: (p) => phases.push(p),
        onProgress: (pct) => progressValues.push(pct),
        onMeta: (m) => {
          metaSeen = m;
        },
      });
      assert.equal(typeof result, 'string', 'uploadImage must return ONLY a string URL');
      assert.ok(result.startsWith(`${MOCK_URL_ENDPOINT}${folder}/`), `Unexpected URL: ${result}`);
      assert.ok(!result.startsWith('data:'), 'Must never return base64/data URL');
      assert.ok(!result.includes('01712345678'), 'Uploaded filename/URL must NEVER contain phone number');
    }

    assert.equal(recordedUploads.length, 6);
    assert.ok(authHeadersSeen.every((h) => h === 'Bearer mock-firebase-id-token-xyz'));
    assert.ok(recordedUploads.every((u) => u.url === 'https://upload.imagekit.io/api/v1/files/upload'));
    assert.ok(recordedUploads.every((u) => u.fileSize < largePhoto.size));
    assert.ok(recordedUploads.every((u) => u.mimeType === 'image/webp'));
    assert.ok(recordedUploads.every((u) => !u.fileName.includes('01712345678')));
    assert.ok(phases.includes('preparing') && phases.includes('uploading'));
    assert.ok(progressValues.includes(100));
    assert.ok(metaSeen && metaSeen.sizeBytes < metaSeen.originalSizeBytes);

    // Folder normalization & unique filenames
    assert.equal(normalizeImageKitFolder('products/SKU-123'), '/products');
    assert.equal(normalizeImageKitFolder('preOrders/receipts'), '/receipts');
    assert.equal(normalizeImageKitFolder('preOrders/proof-of-delivery'), '/pre-orders');
    assert.equal(normalizeImageKitFolder('profilePhotos/uid123'), '/profiles');
    assert.equal(normalizeImageKitFolder('logos/main'), '/brands');
    assert.equal(normalizeImageKitFolder('unknown/misc'), '/misc');
    const fn1 = buildUniqueImageKitFileName('/receipts', 'webp');
    const fn2 = buildUniqueImageKitFileName('/receipts', 'webp');
    assert.notEqual(fn1, fn2);
    assert.ok(fn1.startsWith('receipts_') && fn1.endsWith('.webp'));
  } finally {
    globalThis.fetch = origFetch;
    (globalThis as any).XMLHttpRequest = origXhr;
    if (origNavigator) {
      Object.defineProperty(globalThis, 'navigator', origNavigator);
    } else {
      delete (globalThis as any).navigator;
    }
    __setMediaUploadTestHooks(null);
  }

  console.log('   PASS: uploadImage compresses to WebP, sends Bearer ID token, handles offline, uploads to all 6 folders with unique phone-free filenames, returns URL string only.');
}

function testGetImageUrlAndLegacyCompatibility() {
  console.log('3) Testing getImageUrl() and imgUrl() transform rules...');

  const ikUrl = 'https://ik.imagekit.io/sat_test_account/products/products_123_abc.webp';
  const ikUrlWithExistingTr = 'https://ik.imagekit.io/sat_test_account/products/item.webp?tr=w-900,q-80';
  const cloudinaryUrl = 'https://res.cloudinary.com/cdysd6og/image/upload/v1700000000/products/old_item.webp';
  const firebaseUrl = 'https://firebasestorage.googleapis.com/v0/b/sat/o/products%2Flegacy.jpg?alt=media&token=xyz';
  const localLogo = '/assets/aistudio/f7655215-ebc5-41e0-bb3e-58d6744158a3_02df8a9e.png';
  const blobUrl = 'blob:https://app.example.com/1234-5678';
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';

  assert.equal(isImageKitUrl(ikUrl), true);
  assert.equal(isImageKitUrl(cloudinaryUrl), false);
  assert.equal(isCloudinaryUrl(cloudinaryUrl), true);
  assert.equal(isCloudinaryUrl(ikUrl), false);

  // getImageUrl transforms ONLY ik.imagekit.io
  assert.equal(getImageUrl(ikUrl, { width: 200 }), `${ikUrl}?tr=w-200`);
  assert.equal(getImageUrl(ikUrl, { width: 120 }), `${ikUrl}?tr=w-120`);
  assert.equal(
    getImageUrl(ikUrlWithExistingTr, { width: 240 }),
    'https://ik.imagekit.io/sat_test_account/products/item.webp?tr=w-240%2Cq-80'
  );
  assert.equal(getImageUrl(ikUrl), ikUrl);

  // All non-ImageKit URLs are left 100% untouched by getImageUrl
  assert.equal(getImageUrl(cloudinaryUrl, { width: 200 }), cloudinaryUrl);
  assert.equal(getImageUrl(firebaseUrl, { width: 200 }), firebaseUrl);
  assert.equal(getImageUrl(localLogo, { width: 120 }), localLogo);
  assert.equal(getImageUrl(blobUrl, { width: 200 }), blobUrl);
  assert.equal(getImageUrl(dataUrl, { width: 200 }), dataUrl);

  // imgUrl routes ik.imagekit.io via getImageUrl and preserves legacy Cloudinary transforms
  assert.equal(imgUrl(ikUrl, 'thumb'), `${ikUrl}?tr=w-200`);
  assert.equal(imgUrl(ikUrl, 'card'), `${ikUrl}?tr=w-500`);
  assert.equal(imgUrl(ikUrl, 'full'), ikUrl);
  assert.ok(imgUrl(cloudinaryUrl, 'thumb').includes('/image/upload/c_fill,w_200,h_200,q_auto,f_auto/'));
  assert.equal(imgUrl(firebaseUrl, 'thumb'), firebaseUrl);
  assert.equal(imgUrl(localLogo, 'thumb'), localLogo);

  console.log('   PASS: getImageUrl adds ?tr=w-XXX only for ik.imagekit.io; Cloudinary/Firebase/local/blob/data URLs remain untouched.');
}

async function main() {
  await testAuthEndpoint();
  await testUploadImageHelper();
  testGetImageUrlAndLegacyCompatibility();
  console.log('\nALL IMAGEKIT MOCKED TESTS PASSED!');
}

main().catch((err) => {
  console.error('IMAGEKIT TEST FAILED:', err);
  process.exit(1);
});
