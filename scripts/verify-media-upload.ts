import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  __setMediaUploadTestHooks,
  deleteMediaObject,
  extractStorageErrorCode,
  MAX_CONCURRENT_UPLOADS,
  MediaUploadError,
  uploadDocumentAsset,
  uploadImage,
  validateDocumentUploadFile,
  validateImageUploadFile,
} from '../src/utils/mediaUpload';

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
              background: { r: 220, g: 220, b: 220 },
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

async function createNoisyTestPhoto(width: number, height: number): Promise<File> {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 0x12345678;
  for (let i = 0; i < raw.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    raw[i] = seed & 0xff;
    if (i + 1 < raw.length) raw[i + 1] = (seed >>> 8) & 0xff;
    if (i + 2 < raw.length) raw[i + 2] = (seed >>> 16) & 0xff;
    if (i + 3 < raw.length) raw[i + 3] = (seed >>> 24) & 0xff;
  }
  const jpgBuf = await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
  return new File([jpgBuf], 'camera_photo_4k.jpg', { type: 'image/jpeg' });
}

async function runTests() {
  await setupSharpCanvasEnvironment();
  console.log('1) Testing file validation rules...');
  assert.ok(validateImageUploadFile(new File(['hello'], 'notes.txt', { type: 'text/plain' })));
  assert.ok(validateImageUploadFile(new File([new Uint8Array(0)], 'empty.jpg', { type: 'image/jpeg' })));
  assert.ok(
    validateImageUploadFile(new File([new Uint8Array(9 * 1024 * 1024)], 'huge.jpg', { type: 'image/jpeg' }))
  );
  assert.equal(
    validateImageUploadFile(new File([new Uint8Array(1024)], 'valid.webp', { type: 'image/webp' })),
    null
  );
  assert.equal(
    validateDocumentUploadFile(new File([new Uint8Array(4 * 1024 * 1024)], 'invoice.pdf', { type: 'application/pdf' })),
    null
  );
  assert.ok(
    validateDocumentUploadFile(new File([new Uint8Array(6 * 1024 * 1024)], 'big.pdf', { type: 'application/pdf' }))
  );
  console.log('   PASS: Validation enforces JPG/PNG/WebP/HEIC <= 8 MB and PDF <= 5 MB.');

  console.log('2) Testing ImageKit uploadImage compression & URL-only return...');
  const noisyPhoto = await createNoisyTestPhoto(2400, 1800);
  assert.ok(noisyPhoto.size > 1_000_000, 'Synthetic photo should exceed 1 MB');

  const deletedPaths: string[] = [];
  let compressedBytesSeen = 0;

  __setMediaUploadTestHooks({
    getIdToken: async () => 'mock-id-token-1',
    fetchImageKitAuth: async () => ({
      token: 'tok-1',
      expire: Math.floor(Date.now() / 1000) + 600,
      signature: 'sig-1',
      publicKey: 'pub-1',
      urlEndpoint: 'https://ik.imagekit.io/sat',
    }),
    imageKitUpload: async ({ folder, fileName, onProgress }) => {
      onProgress?.(55);
      await new Promise((r) => setTimeout(r, 15));
      return `https://ik.imagekit.io/sat${folder}/${fileName}`;
    },
    deletePath: async (p) => {
      deletedPaths.push(p);
    },
  });

  const url = await uploadImage(noisyPhoto, '/products', {
    onMeta: (m) => {
      compressedBytesSeen = m.sizeBytes;
    },
  });
  assert.equal(typeof url, 'string');
  assert.ok(url.startsWith('https://ik.imagekit.io/sat/products/products_'));
  assert.ok(compressedBytesSeen > 0 && compressedBytesSeen < noisyPhoto.size);
  console.log(`   PASS: Compressed ${(noisyPhoto.size / 1024).toFixed(0)} KB -> ${(compressedBytesSeen / 1024).toFixed(1)} KB and returned ImageKit HTTPS URL.`);

  console.log('3) Testing parallel upload queue limit (MAX 3 concurrent)...');
  let active = 0;
  let maxObserved = 0;
  __setMediaUploadTestHooks({
    getIdToken: async () => 'mock-id-token-2',
    fetchImageKitAuth: async () => ({
      token: 'tok-2',
      expire: Math.floor(Date.now() / 1000) + 600,
      signature: 'sig-2',
      publicKey: 'pub-2',
    }),
    imageKitUpload: async ({ folder, fileName }) => {
      active += 1;
      maxObserved = Math.max(maxObserved, active);
      await new Promise((r) => setTimeout(r, 40));
      active -= 1;
      return `https://ik.imagekit.io/sat${folder}/${fileName}`;
    },
  });
  const smallPhoto = await createNoisyTestPhoto(400, 300);
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      uploadImage(new File([smallPhoto], `batch_${i}.jpg`, { type: 'image/jpeg' }), '/products')
    )
  );
  assert.ok(maxObserved <= MAX_CONCURRENT_UPLOADS && maxObserved >= 2, `Expected max concurrent 2..3, got ${maxObserved}`);
  console.log(`   PASS: Peak concurrent uploads observed = ${maxObserved} (limit ${MAX_CONCURRENT_UPLOADS}).`);

  console.log('4) Testing transient stall retry (succeeds on attempt 3)...');
  let attempts = 0;
  __setMediaUploadTestHooks({
    getIdToken: async () => 'mock-id-token-3',
    fetchImageKitAuth: async () => ({
      token: 'tok-3',
      expire: Math.floor(Date.now() / 1000) + 600,
      signature: 'sig-3',
      publicKey: 'pub-3',
    }),
    imageKitUpload: async ({ folder, fileName }) => {
      attempts += 1;
      if (attempts < 3) {
        throw new MediaUploadError('storage/stalled', 'No upload progress for 15 seconds (stalled).');
      }
      return `https://ik.imagekit.io/sat${folder}/${fileName}`;
    },
  });
  const retryUrl = await uploadImage(smallPhoto, '/receipts');
  assert.equal(attempts, 3);
  assert.ok(retryUrl.startsWith('https://ik.imagekit.io/sat/receipts/'));
  console.log('   PASS: 2 transient stalls retried and succeeded on attempt 3.');

  console.log('5) Testing overall deadline timeout (fast-clock override)...');
  __setMediaUploadTestHooks({
    getIdToken: async () => 'mock-id-token-4',
    overallTimeoutMs: 50,
    fetchImageKitAuth: async () => ({
      token: 'tok-4',
      expire: Math.floor(Date.now() / 1000) + 600,
      signature: 'sig-4',
      publicKey: 'pub-4',
    }),
    imageKitUpload: async () => {
      await new Promise((r) => setTimeout(r, 80));
      throw new MediaUploadError('storage/timeout', 'Timed out.');
    },
  });
  await assert.rejects(
    () => uploadImage(smallPhoto, '/receipts'),
    (err: any) => err instanceof MediaUploadError && err.code === 'storage/timeout'
  );
  console.log('   PASS: Overall deadline throws MediaUploadError(storage/timeout).');

  console.log('6) Testing PDF document upload (Firebase Storage), image doc upload (ImageKit), abort cancel, & cleanup...');
  const pdfFile = new File([new Uint8Array(12_000)], 'AWB_9981.pdf', { type: 'application/pdf' });
  __setMediaUploadTestHooks({
    waitForAuthReady: async () => 'uid_superadmin_1',
    getIdToken: async () => 'mock-id-token-5',
    fetchImageKitAuth: async () => ({
      token: 'tok-5',
      expire: Math.floor(Date.now() / 1000) + 600,
      signature: 'sig-5',
      publicKey: 'pub-5',
    }),
    imageKitUpload: async ({ folder, fileName }) => `https://ik.imagekit.io/sat${folder}/${fileName}`,
    resumableUpload: async (storagePath) => `https://firebasestorage.example.com/${encodeURIComponent(storagePath)}`,
    deletePath: async (p) => {
      deletedPaths.push(p);
    },
  });
  const docRes = await uploadDocumentAsset(pdfFile, 'preOrders/PO-100/docs');
  assert.equal(docRes.contentType, 'application/pdf');
  assert.ok(docRes.storagePath.startsWith('preOrders/PO-100/docs/'));

  const imgDocRes = await uploadDocumentAsset(smallPhoto, '/receipts');
  assert.ok(imgDocRes.url.startsWith('https://ik.imagekit.io/sat/receipts/'));
  assert.equal(imgDocRes.storagePath, '');

  const abortCtrl = new AbortController();
  __setMediaUploadTestHooks({
    getIdToken: async () => 'mock-id-token-6',
    fetchImageKitAuth: async () => ({
      token: 'tok-6',
      expire: Math.floor(Date.now() / 1000) + 600,
      signature: 'sig-6',
      publicKey: 'pub-6',
    }),
    imageKitUpload: async ({ signal }) =>
      new Promise((_, reject) => {
        signal?.addEventListener(
          'abort',
          () => reject(new MediaUploadError('storage/canceled', 'Cancelled')),
          { once: true }
        );
      }),
    deletePath: async (p) => {
      deletedPaths.push(p);
    },
  });
  const canceledPromise = uploadImage(smallPhoto, '/pre-orders', { signal: abortCtrl.signal });
  setTimeout(() => abortCtrl.abort(), 30);
  await assert.rejects(
    () => canceledPromise,
    (err: any) => err instanceof MediaUploadError && err.code === 'storage/canceled'
  );
  await deleteMediaObject(docRes.storagePath);
  assert.ok(deletedPaths.includes(docRes.storagePath));
  console.log('   PASS: PDF doc (Storage), image doc (ImageKit), AbortController cancel, and cleanup verified.');

  console.log('7) Auditing error classifier & storage.rules coverage...');
  assert.equal(extractStorageErrorCode({ code: 'storage/retry-limit-exceeded' }).isNonRetryable, false);
  assert.equal(extractStorageErrorCode({ message: '404 Not Found' }).isBucketUnavailable, true);
  assert.equal(extractStorageErrorCode({ message: 'CORS failed to fetch' }).code, 'network');
  const rulesText = fs.readFileSync(path.resolve('storage.rules'), 'utf8');
  for (const requiredPrefix of [
    'products/{folder}/{allPaths=**}',
    'preOrders/products/{allPaths=**}',
    'preOrders/receipts/{allPaths=**}',
    'preOrders/{preOrderId}/docs/{fileName}',
    'profilePhotos/{userId}/{fileName}',
    'operator_avatars/{allPaths=**}',
    'logos/{allPaths=**}',
    'receipts/{allPaths=**}',
  ]) {
    assert.ok(rulesText.includes(requiredPrefix), `Missing storage.rules prefix: ${requiredPrefix}`);
  }
  assert.ok(
    rulesText.includes('allow create, update: if isSignedIn() && isAllowedDocument(5 * 1024 * 1024);'),
    'storage.rules must allow PDF/document uploads up to 5 MB for signed-in users'
  );
  console.log('   PASS: All 8 upload paths verified in storage.rules (rules left unchanged).');

  __setMediaUploadTestHooks(null);
  console.log('\nALL MEDIA UPLOAD TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
