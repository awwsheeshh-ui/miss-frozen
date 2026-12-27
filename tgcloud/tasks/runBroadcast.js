import { runLedgerJob } from '../lib/scheduling/run.js';
import { workBroadcast } from '../lib/announce.js';

// Long announcement broadcast, resumed chunk by chunk (flood-control aware).
export default async function (input) {
  return runLedgerJob(input, workBroadcast);
}
