import { recoverJobs, acquireLock, releaseLock } from '../lib/scheduling/jobs.js';
import { backfillDomainJobs } from '../lib/scheduling/sources.js';
import { sweepProtectionReminders } from '../lib/rpg/protect_reminder.js';

// Recovery pass: reclaim leases, re-enqueue due jobs, backfill domain duties
// (covers deploys with pending jobs and days without bot traffic).
export default async function () {
  if (!(await acquireLock('recovery'))) return { status: 'busy' };
  try {
    const backfilled = await backfillDomainJobs();
    const report = await recoverJobs();
    // Safety net for shield reminders: once() keys make this a no-op when the
    // protect job already sent them.
    let protectSent = 0;
    try { protectSent = await sweepProtectionReminders(); } catch (e) { console.error('[recovery protect]', e?.message || e); }
    return { backfilled, protectSent: Number(protectSent) || 0, ...report };
  } finally {
    await releaseLock('recovery');
  }
}
