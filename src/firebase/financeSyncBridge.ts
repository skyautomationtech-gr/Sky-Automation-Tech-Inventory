import type { UserProfile } from '../types';

/**
 * Circular-dependency-safe bridge so db.ts and preOrderDb.ts can trigger
 * incremental Asia/Dhaka `financeDaily` summary updates without statically
 * importing `financeSummary.ts`.
 *
 * Non-blocking: Staff/Manager users are intentionally blocked from writing
 * `financeDaily` by Firestore security rules; `scheduleFinanceDailySync`
 * catches rule denials silently and permitted Super Admin / Admin sessions
 * auto-refresh Today on Finance Summary view load if stale.
 */
export function triggerFinanceSummarySync(
  dates?: Array<string | number | undefined | null>,
  actor?: { role?: string } | null
): void {
  if (actor && actor.role !== 'superadmin' && actor.role !== 'admin') {
    return;
  }
  void import('./financeSummary')
    .then(({ scheduleFinanceDailySync }) => {
      scheduleFinanceDailySync(dates);
    })
    .catch(() => {
      // Non-fatal: primary business write already committed
    });
}
