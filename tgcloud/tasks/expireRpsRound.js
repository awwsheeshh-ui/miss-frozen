import { runLedgerJob } from '../lib/scheduling/run.js';
import { workRpsTimeout } from '../lib/games/lobby.js';

// RPS round timeout: choosing phase (one side moved -> that side wins,
// neither moved -> cancel and refund) or revealed phase (auto-advance).
export default async function (input) {
  return runLedgerJob(input, workRpsTimeout);
}
