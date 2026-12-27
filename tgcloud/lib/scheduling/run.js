/**
 * Shared entry for ledger-backed tasks: each task receives { jobKey } from the
 * ledger and runs its work under claim/complete/fail. Lives in lib/ because
 * every file under tgcloud/tasks/ is a task.
 */
import { runJob, ensureSchedulingSchema } from './jobs.js';

export async function runLedgerJob(input, work) {
  const key = input && typeof input.jobKey === 'string' ? input.jobKey : '';
  if (!key) return { status: 'invalid' };
  await ensureSchedulingSchema();
  return runJob(key, work);
}
