import { runLedgerJob } from '../lib/scheduling/run.js';
import { workGameTimeout } from '../lib/games/lobby.js';

// XOXO abandoned-turn timeout. Re-renders the board when it settles.
export default async function (input) {
  return runLedgerJob(input, workGameTimeout);
}
