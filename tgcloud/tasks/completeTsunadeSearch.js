import { runLedgerJob } from '../lib/scheduling/run.js';
import { workTsunade } from '../lib/rpg/tsunade.js';

// Tsunade search completion (resolves once, then delivers the report).
export default async function (input) {
  return runLedgerJob(input, workTsunade);
}
