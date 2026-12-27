import { runLedgerJob } from '../lib/scheduling/run.js';
import { workPetActivity } from '../lib/pet/schedule.js';

// Pet play/train/feed/rest completion and DM.
export default async function (input) {
  return runLedgerJob(input, workPetActivity);
}
