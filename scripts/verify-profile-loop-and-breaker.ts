import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auth, db } from '../src/firebase/config';
import {
  PERMANENT_SUPERADMIN_EMAIL,
  dbCache,
  ensurePermanentSuperAdminProfile,
  getUserProfile,
  hasPermanentSuperAdminSyncedThisSession,
  localStore,
  resetPermanentSuperAdminSessionGuard,
  updateUserProfile,
} from '../src/firebase/sessionProfile';
import {
  doc,
  getCircuitBreakerTrips,
  getFirestoreMeterSnapshot,
  isBreakerOrQuotaStopError,
  resetCircuitBreaker,
  resetFirestoreMeter,
  setDoc,
  setFirestoreMeterEnabled,
  setMeteredFirestoreMockHandlers,
} from '../src/firebase/meteredFirestore';
import type { UserProfile } from '../src/types';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, val: string) => {
      store.set(key, String(val));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
}

function setupMockEnvironment() {
  const ls = createMemoryStorage();
  const ss = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: ls,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: ss,
    configurable: true,
  });

  const dispatchedEvents: string[] = [];
  if (typeof globalThis.window === 'undefined') {
    Object.defineProperty(globalThis, 'window', {
      value: {
        localStorage: ls,
        sessionStorage: ss,
        location: { search: '', pathname: '/', href: 'http://localhost:3000/' },
        dispatchEvent: (ev: any) => {
          dispatchedEvents.push(ev?.type || 'unknown');
          return true;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      configurable: true,
    });
  }
  if (typeof globalThis.CustomEvent === 'undefined') {
    (globalThis as any).CustomEvent = class CustomEvent<T = any> {
      type: string;
      detail: T;
      constructor(type: string, init?: { detail?: T }) {
        this.type = type;
        this.detail = init?.detail as T;
      }
    };
  }
  return { ls, ss, dispatchedEvents };
}

function verifyStaticInvariants() {
  const root = process.cwd();
  const profileViewSrc = fs.readFileSync(path.join(root, 'src/components/ProfileSettingsView.tsx'), 'utf8');
  const themeCtxSrc = fs.readFileSync(path.join(root, 'src/design-system/ThemeContext.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const notifSrc = fs.readFileSync(path.join(root, 'src/components/NotificationCenter.tsx'), 'utf8');
  const sessionSrc = fs.readFileSync(path.join(root, 'src/firebase/sessionProfile.ts'), 'utf8');

  // 1. ProfileSettingsView must not call write functions in effects, and must baseline DEFAULT_NOTIFICATION_PREFS
  assert.ok(
    profileViewSrc.includes('DEFAULT_NOTIFICATION_PREFS'),
    'ProfileSettingsView must use DEFAULT_NOTIFICATION_PREFS for clean dirty state on open'
  );
  assert.ok(
    profileViewSrc.includes('onRefreshUser(photoPatch)') &&
      profileViewSrc.includes('onRefreshUser(updatedData)'),
    'ProfileSettingsView must pass updated fields to onRefreshUser to avoid extra Firestore reads'
  );
  assert.ok(
    profileViewSrc.includes("user.role !== 'superadmin'"),
    'ProfileSettingsView must hide technical breaker/quota messages from non-superadmin staff'
  );

  // 2. ThemeContext must deduplicate & notify parent state synchronously
  assert.ok(
    themeCtxSrc.includes('lastPersistedPrefRef') &&
      themeCtxSrc.includes('persistQueueRef') &&
      themeCtxSrc.includes('onThemePersisted'),
    'ThemeContext must serialize/deduplicate writes and call onThemePersisted'
  );
  // Ensure no useEffect in ThemeContext calls updateUserProfile
  const themeEffectBlocks = themeCtxSrc.match(/useEffect\s*\([\s\S]*?\}\s*,\s*\[[^\]]*\]\s*\)/g) || [];
  for (const block of themeEffectBlocks) {
    assert.ok(
      !block.includes('updateUserProfile'),
      'ThemeContext useEffect must never call updateUserProfile'
    );
  }

  // 3. App.tsx refreshUserProfile must perform 0 Firestore reads & use Super Admin dismissible toast
  const refreshUserMatch = appSrc.match(/const refreshUserProfile\s*=[\s\S]*?^\s*\};/m);
  assert.ok(refreshUserMatch, 'App.tsx refreshUserProfile must exist');
  assert.ok(
    !refreshUserMatch[0].includes('getUserProfile') &&
      !refreshUserMatch[0].includes('findUserProfileByEmail'),
    'App.tsx refreshUserProfile must NOT trigger getUserProfile or findUserProfileByEmail reads'
  );
  assert.ok(
    appSrc.includes('onThemePersisted={(newPref)') &&
      appSrc.includes('refreshUserProfile({ themePreference: newPref })'),
    'App.tsx ThemeProvider must wire onThemePersisted to refreshUserProfile'
  );
  assert.ok(
    appSrc.includes('isUserSuperAdmin && circuitBreakerTrips.length > 0 && !breakerToastDismissed') &&
      appSrc.includes('Copy details') &&
      appSrc.includes('Re-arm Breaker') &&
      !appSrc.includes('FIRESTORE CIRCUIT BREAKER TRIPPED'),
    'App.tsx must replace the full-width red banner with a dismissible Super-Admin-only toast with Copy details and Re-arm Breaker'
  );

  // 4. NotificationCenter hides technical breaker/quota text from normal staff
  assert.ok(
    notifSrc.includes("user?.role === 'superadmin'"),
    'NotificationCenter must only expose technical breaker errors to superadmin'
  );

  // 5. sessionProfile includes session guard & equality check
  assert.ok(
    sessionSrc.includes('hasPermanentSuperAdminSyncedThisSession') &&
      sessionSrc.includes('areProfileValuesEqual') &&
      sessionSrc.includes('changedPatch'),
    'sessionProfile must guard superadmin repair per session and diff fields before writing'
  );
}

async function verifyNoUseEffectDirectWritesAcrossSrc() {
  const root = path.join(process.cwd(), 'src');
  const writeCallPattern =
    /\b(updateUserProfile|setDoc|updateDoc|addDoc|deleteDoc|writeBatch|runTransaction)\s*\(/;
  const tsxFiles: string[] = [];

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) tsxFiles.push(full);
    }
  };
  walk(root);

  const violations: string[] = [];
  for (const file of tsxFiles) {
    const content = fs.readFileSync(file, 'utf8');
    let idx = 0;
    while ((idx = content.indexOf('useEffect(', idx)) !== -1) {
      let depth = 0;
      let started = false;
      let end = idx;
      for (let i = idx; i < content.length; i++) {
        if (content[i] === '(') {
          depth++;
          started = true;
        } else if (content[i] === ')') {
          depth--;
          if (started && depth === 0) {
            end = i + 1;
            break;
          }
        }
      }
      const effectBody = content.slice(idx, end);
      if (writeCallPattern.test(effectBody)) {
        violations.push(`${path.relative(process.cwd(), file)}:${content.slice(0, idx).split('\n').length}`);
      }
      idx = end;
    }
  }
  assert.equal(
    violations.length,
    0,
    `No useEffect should directly invoke Firestore write primitives, found: ${violations.join(', ')}`
  );
}

async function runMockedTests() {
  const { ls, ss } = setupMockEnvironment();
  verifyStaticInvariants();
  await verifyNoUseEffectDirectWritesAcrossSrc();

  const uid = 'sa-user-1';
  const baseProfile: UserProfile = {
    id: uid,
    name: 'Super Admin',
    email: PERMANENT_SUPERADMIN_EMAIL,
    role: 'superadmin',
    status: 'approved',
    active: true,
    subBrandAccess: ['GZ', 'RTX'],
    themePreference: 'system',
    twoFactorEnabled: false,
    notificationPrefs: {
      orderUpdates: true,
      lowStockAlerts: true,
      pendingApprovals: true,
      duePaymentReminders: true,
      systemAnnouncements: true,
    },
    createdAt: 1700000000000,
  };

  let readCalls = 0;
  const writes: Array<{ path: string; data: any; options?: any }> = [];
  let remoteDocData: Record<string, any> = { ...baseProfile };

  if (typeof (auth as any)?.authStateReady === 'function') {
    await (auth as any).authStateReady();
  }

  // Pretend auth.currentUser is signed in (offline mock only)
  const originalCurrentUserDesc = Object.getOwnPropertyDescriptor(auth, 'currentUser');
  Object.defineProperty(auth, 'currentUser', {
    value: {
      uid,
      email: PERMANENT_SUPERADMIN_EMAIL,
      displayName: 'Super Admin',
      _stopProactiveRefresh: () => {},
      _startProactiveRefresh: () => {},
    },
    configurable: true,
  });

  try {

  setMeteredFirestoreMockHandlers({
    getDoc: async () => {
      readCalls++;
      return {
        exists: () => Boolean(remoteDocData),
        id: uid,
        data: () => ({ ...remoteDocData }),
      };
    },
    getDocs: async () => {
      readCalls++;
      return { docs: [], empty: true, size: 0 };
    },
    setDoc: async (ref: any, data: any, options?: any) => {
      const pathStr = ref?.path || `users/${ref?.id || uid}`;
      writes.push({ path: pathStr, data, options });
      if (options?.merge) {
        remoteDocData = { ...remoteDocData, ...data };
      } else {
        remoteDocData = { ...data };
      }
    },
    updateDoc: async (ref: any, data: any) => {
      const pathStr = ref?.path || `users/${ref?.id || uid}`;
      writes.push({ path: pathStr, data });
      remoteDocData = { ...remoteDocData, ...data };
    },
  });

  resetCircuitBreaker();
  setFirestoreMeterEnabled(true);
  ls.clear();
  ss.clear();
  dbCache.users = null;
  resetPermanentSuperAdminSessionGuard();

  // Seed cache as after login
  localStore.set('user_' + uid, baseProfile);
  readCalls = 0;
  writes.length = 0;

  // Scenario A: Login getUserProfile loads once (1 read, 0 repair writes); opening Profile Settings & tabs does 0 writes & 0 reads
  const loggedInUser = await getUserProfile(uid);
  assert.ok(loggedInUser && loggedInUser.id === uid);
  assert.equal(readCalls, 1, 'Initial login getUserProfile should perform 1 read');
  assert.equal(writes.length, 0, 'Initial login with valid profile should perform 0 writes');

  // Opening Profile Settings uses in-memory/cached user state (0 reads, 0 writes)
  readCalls = 0;
  const cachedUser = localStore.get<UserProfile>('user_' + uid);
  assert.ok(cachedUser && cachedUser.id === uid);
  assert.equal(readCalls, 0, 'Opening Profile Settings should perform 0 reads');
  assert.equal(writes.length, 0, 'Opening Profile Settings tabs should perform 0 writes');

  // Scenario B: Saving a changed field causes 1 write (diff-only) & 0 extra reads
  await updateUserProfile(uid, { name: 'Arafat Rahman', phone: '+8801711000000' });
  assert.equal(writes.length, 1, 'Saving changed fields must perform exactly 1 write');
  assert.deepEqual(
    writes[0].data,
    { name: 'Arafat Rahman', phone: '+8801711000000' },
    'updateUserProfile must write ONLY changed fields'
  );
  assert.equal(readCalls, 0, 'Profile save must perform 0 Firestore reads');
  assert.equal(localStore.get<UserProfile>('user_' + uid)?.name, 'Arafat Rahman');

  // Scenario C: Repeating identical save causes 0 writes
  await updateUserProfile(uid, { name: 'Arafat Rahman', phone: '+8801711000000' });
  assert.equal(writes.length, 1, 'Saving identical values again must perform 0 writes');

  // Scenario D: Nested object with reordered keys causes 0 writes when values match
  await updateUserProfile(uid, {
    notificationPrefs: {
      systemAnnouncements: true,
      duePaymentReminders: true,
      pendingApprovals: true,
      lowStockAlerts: true,
      orderUpdates: true,
    },
  });
  assert.equal(writes.length, 1, 'Reordered identical notificationPrefs must perform 0 writes');

  // Scenario E: Account tab theme preference write & idempotency
  await updateUserProfile(uid, { themePreference: 'dark' });
  assert.equal(writes.length, 2, 'Changing themePreference to dark writes once');
  assert.deepEqual(writes[1].data, { themePreference: 'dark' });
  await updateUserProfile(uid, { themePreference: 'dark' });
  assert.equal(writes.length, 2, 'Repeating themePreference=dark writes 0 times');
  await updateUserProfile(uid, { themePreference: 'light' });
  assert.equal(writes.length, 3, 'Changing themePreference to light writes once');
  assert.deepEqual(writes[2].data, { themePreference: 'light' });
  assert.equal(readCalls, 0, 'Theme toggles must trigger 0 Firestore reads');

  // Scenario F: Guarded login-time ensurePermanentSuperAdminProfile runs once per session & skips valid profile
  writes.length = 0;
  readCalls = 0;
  const validSuperAdminResult = await ensurePermanentSuperAdminProfile(
    uid,
    PERMANENT_SUPERADMIN_EMAIL,
    'Arafat Rahman'
  );
  assert.ok(validSuperAdminResult);
  assert.equal(writes.length, 0, 'Valid Super Admin profile needs 0 repair writes at login');
  assert.equal(hasPermanentSuperAdminSyncedThisSession(uid), true);

  // Now simulate corrupted remote profile on a fresh session
  resetPermanentSuperAdminSessionGuard(uid);
  remoteDocData = {
    ...baseProfile,
    role: 'staff',
    status: 'pending_approval',
    active: false,
    themePreference: 'dark',
  };
  localStore.set('user_' + uid, remoteDocData as UserProfile);
  const repaired = await ensurePermanentSuperAdminProfile(uid, PERMANENT_SUPERADMIN_EMAIL, 'Super Admin');
  assert.ok(repaired);
  assert.equal(repaired.role, 'superadmin');
  assert.equal(repaired.status, 'approved');
  assert.equal(repaired.active, true);
  assert.equal(repaired.themePreference, 'dark', 'Repair must preserve user themePreference');
  assert.equal(writes.length, 1, 'Corrupted Super Admin profile repairs in 1 minimal write');
  const repairData = writes[0].data as Record<string, any>;
  assert.equal(repairData.role, 'superadmin');
  assert.equal(repairData.status, 'approved');
  assert.equal(repairData.active, true);
  assert.equal(typeof repairData.updatedAt, 'number');
  assert.equal('themePreference' in repairData, false, 'Repair must not overwrite themePreference');
  assert.equal('name' in repairData, false, 'Repair must not overwrite name');

  // Calling ensurePermanentSuperAdminProfile again in same session -> 0 writes, 0 reads
  readCalls = 0;
  await ensurePermanentSuperAdminProfile(uid, PERMANENT_SUPERADMIN_EMAIL, 'Super Admin');
  assert.equal(writes.length, 1, 'Second login-time repair check in same session performs 0 writes');
  assert.equal(readCalls, 0, 'Second login-time repair check in same session performs 0 reads');

  // Scenario G: Circuit breaker trips on 5th call in 10s, and Re-arm Breaker resets trips + meter counters
  resetCircuitBreaker();
  writes.length = 0;
  const helperWriteFromSameSite = async (n: number) => {
    await setDoc(doc(db, 'users', uid), { marker: n } as any, { merge: true });
  };
  let caughtBreaker: unknown = null;
  for (let i = 1; i <= 5; i++) {
    try {
      await helperWriteFromSameSite(i);
    } catch (err) {
      caughtBreaker = err;
    }
  }
  assert.ok(isBreakerOrQuotaStopError(caughtBreaker), '5th rapid call from same site must trip breaker');
  assert.equal(getCircuitBreakerTrips().length, 1);
  assert.equal(getCircuitBreakerTrips()[0].callsIn10s, 5);
  assert.equal(getCircuitBreakerTrips()[0].collection, 'users');
  assert.equal(writes.length, 4, 'First 4 calls write and 5th tripped call is blocked before hitting Firestore');

  const meterBeforeReset = getFirestoreMeterSnapshot();
  assert.ok(meterBeforeReset.totalCalls >= 4 && meterBeforeReset.totalWrites >= 4);

  // Re-arm Breaker resets both trips AND meter/sliding counters
  resetCircuitBreaker();
  assert.equal(getCircuitBreakerTrips().length, 0, 'Re-arm Breaker clears tripped calls');
  const meterAfterReset = getFirestoreMeterSnapshot();
  assert.equal(meterAfterReset.totalCalls, 0, 'Re-arm Breaker resets totalCalls');
  assert.equal(meterAfterReset.totalReads, 0, 'Re-arm Breaker resets totalReads');
  assert.equal(meterAfterReset.totalWrites, 0, 'Re-arm Breaker resets totalWrites');
  assert.equal(Object.keys(meterAfterReset.byCollection).length, 0, 'Re-arm Breaker clears collection stats');

  // Next write succeeds cleanly after re-arm
  await helperWriteFromSameSite(6);
  assert.equal(writes.length, 5);
  assert.equal(getCircuitBreakerTrips().length, 0);

  console.log('PASS: verify-profile-loop-and-breaker.ts (all static & offline mocked checks passed)');
  } finally {
    setMeteredFirestoreMockHandlers(null);
    if (originalCurrentUserDesc) {
      Object.defineProperty(auth, 'currentUser', originalCurrentUserDesc);
    } else {
      delete (auth as any).currentUser;
    }
  }
}

runMockedTests().catch((err) => {
  console.error('FAIL: verify-profile-loop-and-breaker.ts', err);
  process.exit(1);
});
