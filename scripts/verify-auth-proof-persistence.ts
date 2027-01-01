import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import {
  __setSmtpTestHooks,
  createOtpChallenge,
  LOGIN_OTP_PROOF_TTL_MS,
  LOGIN_OTP_TRUSTED_PROOF_TTL_MS,
} from '../api/_smtp.js';
import {
  __setAuthProofTestHooks,
  handleCheckProofRequest,
  handleVerifyOtpRequest,
} from '../api/_authProof.js';

// Lightweight in-memory Web Storage mock for Node testing
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

function makeReq(token: string, origin = 'https://sat-erp.vercel.app'): IncomingMessage {
  return {
    method: 'POST',
    headers: {
      host: 'sat-erp.vercel.app',
      origin,
      authorization: token ? `Bearer ${token}` : '',
      'content-type': 'application/json',
      'x-requested-with': 'XMLHttpRequest',
    },
    socket: { remoteAddress: '203.0.113.10' },
  } as unknown as IncomingMessage;
}

function decodeProofPayload(proof: string): Record<string, any> {
  const [payloadB64] = proof.split('.');
  return JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
}

async function runTests() {
  const secretA = 'test-secret-key-at-least-32-chars-long-alpha-12345';
  const secretB = 'rotated-secret-key-at-least-32-chars-long-beta-9999';
  const baseNow = Date.UTC(2027, 0, 1, 12, 0, 0);
  let now = baseNow;
  const testUid = 'uid-admin-1';
  const testOtp = '482913';

  process.env.AUTH_PROOF_SECRET = secretA;
  process.env.FIREBASE_API_KEY = 'test-firebase-api-key';

  __setAuthProofTestHooks({ nowMs: () => now, resetState: true });
  __setSmtpTestHooks({
    nowMs: () => now,
    resetRateLimits: true,
    fetchImpl: async (url: any) => {
      if (String(url).includes('identitytoolkit.googleapis.com')) {
        return new Response(
          JSON.stringify({
            users: [{ localId: testUid, email: 'admin@example.com', emailVerified: true }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    },
  });

  // 1. Server-controlled TTL: remember=true -> 30 days, ignores client-sent exp/ttl
  const ch1 = createOtpChallenge(testUid, testOtp, secretA, now);
  const resTrusted = await handleVerifyOtpRequest(makeReq('fake-id-token'), {
    challenge: ch1.challenge,
    otp: testOtp,
    remember: true,
    exp: baseNow + 999 * 24 * 60 * 60 * 1000,
    expiresAt: baseNow + 999 * 24 * 60 * 60 * 1000,
    ttl: 999999999999,
    duration: 999999999999,
  });
  assert.equal(resTrusted.status, 200);
  assert.equal(resTrusted.body.success, true);
  assert.equal(resTrusted.body.expiresAt, baseNow + LOGIN_OTP_TRUSTED_PROOF_TTL_MS);
  const trustedPayload = decodeProofPayload(resTrusted.body.proof);
  assert.deepEqual(Object.keys(trustedPayload).sort(), ['exp', 'type', 'uid']);
  assert.equal(trustedPayload.type, 'otp');
  assert.equal(trustedPayload.uid, testUid);
  assert.equal(trustedPayload.exp, baseNow + 30 * 24 * 60 * 60 * 1000);
  console.log('PASS 1: remember=true issues 30-day proof with strict { uid, exp, type } payload');

  // 2. Server-controlled TTL: remember=false / omitted / non-boolean -> 12 hours
  for (const variant of [
    { label: 'false', body: { remember: false } },
    { label: 'omitted', body: {} },
    { label: 'string "yes"', body: { remember: 'yes' } },
    { label: 'number 1', body: { remember: 1 } },
  ]) {
    const ch = createOtpChallenge(testUid, testOtp, secretA, now);
    const res = await handleVerifyOtpRequest(makeReq('fake-id-token'), {
      challenge: ch.challenge,
      otp: testOtp,
      ...variant.body,
      exp: baseNow + 365 * 24 * 60 * 60 * 1000,
    });
    assert.equal(res.status, 200, `Expected 200 for remember=${variant.label}`);
    assert.equal(
      res.body.expiresAt,
      baseNow + LOGIN_OTP_PROOF_TTL_MS,
      `Expected 12h TTL for remember=${variant.label}`
    );
  }
  console.log('PASS 2: remember=false/omitted/non-boolean all enforce 12h TTL');

  // 3. Trusted proof remains valid at day 29.5 (no interruption in final 24h) and expires past day 30
  now = baseNow + 29 * 24 * 60 * 60 * 1000 + 12 * 60 * 60 * 1000;
  const checkDay29 = await handleCheckProofRequest(makeReq('fake-id-token'), {
    proof: resTrusted.body.proof,
  });
  assert.equal(checkDay29.status, 200);
  assert.equal(checkDay29.body.valid, true);

  now = baseNow + 30 * 24 * 60 * 60 * 1000 + 1000;
  const checkExpired = await handleCheckProofRequest(makeReq('fake-id-token'), {
    proof: resTrusted.body.proof,
  });
  assert.equal(checkExpired.status, 401);
  assert.equal(checkExpired.body.code, 'INVALID_PROOF');
  console.log('PASS 3: Trusted proof valid through final 24h and rejected with 401 INVALID_PROOF after 30d');

  // 4. Global kill-switch: rotating AUTH_PROOF_SECRET invalidates existing proof with 401 INVALID_PROOF
  now = baseNow + 1000;
  process.env.AUTH_PROOF_SECRET = secretB;
  const checkRotated = await handleCheckProofRequest(makeReq('fake-id-token'), {
    proof: resTrusted.body.proof,
  });
  assert.equal(checkRotated.status, 401);
  assert.equal(checkRotated.body.code, 'INVALID_PROOF');
  process.env.AUTH_PROOF_SECRET = secretA;
  console.log('PASS 4: Rotating AUTH_PROOF_SECRET forces 401 INVALID_PROOF (kill-switch verified)');

  // 5. Client storage, 6h cache, 15m retry cooldown, and soft check-proof failure decisions
  const localStorageMock = new MemoryStorage();
  const sessionStorageMock = new MemoryStorage();
  (globalThis as any).window = {};
  (globalThis as any).localStorage = localStorageMock;
  (globalThis as any).sessionStorage = sessionStorageMock;

  const {
    OTP_PROOF_CHECK_INTERVAL_MS,
    OTP_PROOF_RETRY_COOLDOWN_MS,
    OTP_PROOF_STORAGE_KEY,
    clearOtpProof,
    evaluateOtpProofCheckOutcome,
    getStoredOtpProof,
    markOtpProofRetryAttempt,
    saveOtpProof,
    shouldRetryOtpProofNow,
    shouldVerifyOtpProofNow,
  } = await import('../src/lib/authProof.js');

  // 5a. remember=true survives tab/APK restart (sessionStorage cleared)
  saveOtpProof(resTrusted.body.proof, true, baseNow);
  assert.equal(localStorageMock.getItem(OTP_PROOF_STORAGE_KEY), resTrusted.body.proof);
  sessionStorageMock.clear();
  assert.equal(getStoredOtpProof(), resTrusted.body.proof);
  console.log('PASS 5a: remember=true proof persists in localStorage across sessionStorage wipe');

  // 5b. 6-hour check-proof cache skips within 6h, triggers at/after 6h
  assert.equal(shouldVerifyOtpProofNow(baseNow + OTP_PROOF_CHECK_INTERVAL_MS - 1), false);
  assert.equal(shouldVerifyOtpProofNow(baseNow + OTP_PROOF_CHECK_INTERVAL_MS), true);
  console.log('PASS 5b: check-proof is skipped within 6h and runs again at >=6h');

  // 5c. 15-minute retry cooldown prevents repeated retries
  assert.equal(shouldRetryOtpProofNow(baseNow + 1000), true);
  markOtpProofRetryAttempt(baseNow + 1000);
  assert.equal(shouldRetryOtpProofNow(baseNow + 1000 + OTP_PROOF_RETRY_COOLDOWN_MS - 1), false);
  assert.equal(shouldRetryOtpProofNow(baseNow + 1000 + OTP_PROOF_RETRY_COOLDOWN_MS), true);
  console.log('PASS 5c: transient failure retry cooldown capped at 1 retry per 15m');

  // 5d. remember=false stores ONLY in sessionStorage and clears localStorage copy
  saveOtpProof(resTrusted.body.proof, false, baseNow);
  assert.equal(sessionStorageMock.getItem(OTP_PROOF_STORAGE_KEY), resTrusted.body.proof);
  assert.equal(localStorageMock.getItem(OTP_PROOF_STORAGE_KEY), null);
  sessionStorageMock.clear();
  assert.equal(getStoredOtpProof(), '');
  console.log('PASS 5d: remember=false keeps proof session-only and removes localStorage copy');

  // 5e. Soft handling on transient check-proof errors vs hard reject on 401 INVALID_PROOF
  const transientReasons = [
    'network',
    'timeout',
    'rate_limited',
    'server_error',
    'misconfigured',
    'token_error',
    'unauthorized',
  ] as const;
  for (const reason of transientReasons) {
    assert.equal(
      evaluateOtpProofCheckOutcome({ valid: false, reason }, resTrusted.body.proof, testUid, baseNow + 1000),
      'allow_degraded',
      `Expected allow_degraded for transient reason=${reason}`
    );
  }
  assert.equal(
    evaluateOtpProofCheckOutcome(
      { valid: false, status: 401, code: 'INVALID_PROOF', reason: 'invalid_proof' },
      resTrusted.body.proof,
      testUid,
      baseNow + 1000
    ),
    'reject_to_otp'
  );
  assert.equal(
    evaluateOtpProofCheckOutcome(
      { valid: false, reason: 'network' },
      resTrusted.body.proof,
      'other-uid',
      baseNow + 1000
    ),
    'reject_to_otp'
  );
  assert.equal(
    evaluateOtpProofCheckOutcome(
      { valid: false, reason: 'network' },
      resTrusted.body.proof,
      testUid,
      baseNow + 31 * 24 * 60 * 60 * 1000
    ),
    'reject_to_otp'
  );
  console.log('PASS 5e: Transient failures keep session alive; 401 INVALID_PROOF / wrong UID / expired proof return to OTP');

  // 5f. Manual logout clearOtpProof clears both storages
  saveOtpProof(resTrusted.body.proof, true, baseNow);
  markOtpProofRetryAttempt(baseNow);
  clearOtpProof();
  assert.equal(getStoredOtpProof(), '');
  assert.equal(localStorageMock.getItem('sat_otp_proof_verified_at'), null);
  assert.equal(localStorageMock.getItem('sat_otp_proof_retry_at'), null);
  assert.equal(sessionStorageMock.getItem('sat_otp_proof_verified_at'), null);
  assert.equal(sessionStorageMock.getItem('sat_otp_proof_retry_at'), null);
  console.log('PASS 5f: clearOtpProof wipes proof and timestamps from both storages');

  // 6. Static checks: disabled user logout, persistence order, checkbox label, Staff flow isolated
  const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(
    appSource.includes("profile.active === false && profile.role !== 'superadmin'"),
    'Disabled/inactive user logout check must stay intact'
  );
  assert.ok(appSource.includes('sessionsRevokedAt'), 'sessionsRevokedAt revocation check must stay intact');

  const firebaseConfigSource = fs.readFileSync(path.resolve(process.cwd(), 'src/firebase/config.ts'), 'utf8');
  const localIdx = firebaseConfigSource.indexOf('browserLocalPersistence');
  const sessionIdx = firebaseConfigSource.indexOf('browserSessionPersistence');
  assert.ok(localIdx > 0 && (sessionIdx === -1 || localIdx < sessionIdx), 'Local persistence must precede session persistence');

  const splashSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SplashAndAuth.tsx'), 'utf8');
  assert.ok(splashSource.includes('এই ডিভাইসে ৩০ দিন মনে রাখুন'), 'Bengali remember-device label must exist');
  assert.ok(splashSource.includes('শুধু নিজের বিশ্বস্ত ফোন/কম্পিউটারে টিক দিন'), 'Bengali helper text must exist');
  assert.ok(splashSource.includes('{loginChallenge && ('), 'Remember-device checkbox must be scoped to email-OTP flow only');
  console.log('PASS 6: Disabled-user logout, local persistence, checkbox copy, and Staff flow isolation verified');

  console.log('ALL AUTH PROOF PERSISTENCE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
