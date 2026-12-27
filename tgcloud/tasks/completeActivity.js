import { runLedgerJob } from '../lib/scheduling/run.js';
import { workActivity } from '../lib/activities.js';

// Shinobi patrol/mission completion. Payload kept backward-compatible.
export default async function (input) {
  return runLedgerJob(input, workActivity);
}
