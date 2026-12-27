import { runLedgerJob } from '../lib/scheduling/run.js';
import { workBbqRecovery } from '../lib/map/bbq.js';

// BBQ / Hot Springs recovery completion. Name is fixed by TASK_FOR_TYPE.
export default async function (input) {
  return runLedgerJob(input, workBbqRecovery);
}
