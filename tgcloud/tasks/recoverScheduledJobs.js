import { recoverJobs, acquireLock, releaseLock } from '../lib/scheduling/jobs.js';
import { backfillDomainJobs } from '../lib/scheduling/sources.js';

// Recovery pass: reclaim leases, re-enqueue due jobs, backfill domain duties
// (covers deploys with pending jobs and days without bot traffic).
export default async function () {
  if (!(await acquireLock('recovery'))) return { status: 'busy' };
  try {
    const backfilled = await backfillDomainJobs();
    const report = await recoverJobs();
    return { backfilled, ...report };
  } finally {
    await releaseLock('recovery');
  }
}
