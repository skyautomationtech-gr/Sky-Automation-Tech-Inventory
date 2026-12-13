import { initializeApp, getApps, getApp } from 'firebase/app';
import { 
  getAuth, 
  initializeAuth,
  browserLocalPersistence, 
  indexedDBLocalPersistence,
  browserSessionPersistence,
  inMemoryPersistence,
  browserPopupRedirectResolver
} from 'firebase/auth';
import { 
  initializeFirestore, 
  persistentLocalCache, 
  persistentMultipleTabManager,
  getFirestore 
} from 'firebase/firestore';
import appletConfig from '../../firebase-applet-config.json';

export const isFirebaseConfigured = Boolean(
  appletConfig.apiKey && 
  appletConfig.projectId && 
  appletConfig.projectId !== 'remixed-project-id'
);

// Configuration keys for Firebase
// Sourced dynamically from environment variables and firebase-applet-config.json
export const firebaseConfig = {
  apiKey: appletConfig.apiKey || "",
  authDomain: appletConfig.authDomain || "",
  projectId: appletConfig.projectId || "",
  storageBucket: appletConfig.storageBucket || "",
  messagingSenderId: appletConfig.messagingSenderId || "",
  appId: appletConfig.appId || ""
};

// Initialize Firebase safely
let appInstance: any;
try {
  appInstance = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
} catch (initErr) {
  console.warn("Firebase initializeApp caught fallback:", initErr);
  appInstance = getApps()[0] || null;
}
const app = appInstance;

// Configure auth persistence declaratively at initialization time so Auth does not
// execute redundant async setPersistence migrations after getAuth() already started restoring.
let authInstance: any = {};
if (app) {
  const isBrowser = typeof window !== 'undefined';
  try {
    authInstance = isBrowser
      ? initializeAuth(app, {
          persistence: [
            browserLocalPersistence,
            indexedDBLocalPersistence,
            browserSessionPersistence,
            inMemoryPersistence,
          ],
          popupRedirectResolver: browserPopupRedirectResolver,
        })
      : initializeAuth(app, { persistence: inMemoryPersistence });
  } catch {
    authInstance = getAuth(app);
  }
}
export const auth = authInstance;
export const authPersistenceReady: Promise<void> = Promise.resolve();

const DB_NAME = (appletConfig as any).firestoreDatabaseId || "ai-studio-6630a5d3-18da-424e-ba5b-db65e1dcfa41";

// Initialize Firestore with Persistent IndexedDB multi-tab cache
// This dramatically reduces billable read costs by serving cached data locally and only fetching changed documents.
let firestoreDb: any;
try {
  firestoreDb = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager()
    })
  }, DB_NAME);
} catch (e) {
  try {
    firestoreDb = getFirestore(app, DB_NAME);
  } catch (err2) {
    console.warn("Firestore initialization fallback:", err2);
    firestoreDb = getFirestore(app);
  }
}

export const db = firestoreDb;

// Lazy Storage initialization (avoids bundling firebase/storage in login / tracking / Cloudinary paths)
let storageInstance: any = null;
let storageInitPromise: Promise<any> | null = null;

export async function getFirebaseStorage(): Promise<any> {
  if (storageInstance) return storageInstance;
  if (!app) return null;
  if (!storageInitPromise) {
    storageInitPromise = import('firebase/storage')
      .then(({ getStorage }) => {
        const cleanBucket = (firebaseConfig.storageBucket || '').trim().replace(/^gs:\/\//, '');
        const instance = cleanBucket
          ? getStorage(app, `gs://${cleanBucket}`)
          : getStorage(app);
        if (instance) {
          // Prevent default 600s silent SDK retry stalls; mediaUpload layer controls 15s stall & 3x retry
          instance.maxUploadRetryTime = 15000;
          instance.maxOperationRetryTime = 20000;
        }
        storageInstance = instance;
        return instance;
      })
      .catch((error) => {
        storageInitPromise = null;
        console.warn("Firebase Storage service is not available in this environment:", error);
        return null;
      });
  }
  return storageInitPromise;
}

// Note: If Firebase Storage is unavailable or lacks permission,
// mediaUpload falls back cleanly without blocking UI workflows.
export default app;

