import { runLedgerJob } from '../lib/scheduling/run.js';
import { workClone } from '../lib/rpg/combat.js';

// Shadow Clone window timeout. Name is fixed by TASK_FOR_TYPE; do not rename.
export default async function (input) {
  return runLedgerJob(input, workClone);
}
