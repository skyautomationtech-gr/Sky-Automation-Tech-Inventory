import { doc, getDoc } from 'firebase/firestore';
import { db } from './config';
import { PublicTrackingRecord } from '../types';
import { isSafeTrackingTokenFormat } from '../preOrders/tracking';

export type PublicTrackingFetchResult =
  | { status: 'ok'; record: PublicTrackingRecord }
  | { status: 'not_found' }
  | { status: 'network_error'; message: string };

/**
 * UNAUTHENTICATED SINGLE-DOCUMENT LOOKUP ONLY.
 * Executes ONLY `getDoc(doc(db, 'publicTracking', token))`.
 * Kept separate from preOrderDb.ts so /track/:token never pulls admin/ERP DB bundles.
 */
export async function getPublicTrackingByToken(
  token: string
): Promise<PublicTrackingFetchResult> {
  const cleanToken = (token || '').trim();
  if (!isSafeTrackingTokenFormat(cleanToken)) {
    return { status: 'not_found' };
  }

  try {
    const snap = await getDoc(doc(db, 'publicTracking', cleanToken));
    if (!snap.exists()) {
      return { status: 'not_found' };
    }
    const data = snap.data() as PublicTrackingRecord;
    if (data.enabled !== true) {
      return { status: 'not_found' };
    }
    return { status: 'ok', record: data };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'permission-denied' || code === 'not-found') {
      return { status: 'not_found' };
    }
    return {
      status: 'network_error',
      message: 'Unable to reach tracking server right now. Check your internet connection and retry.',
    };
  }
}
