import { runLedgerJob } from '../lib/scheduling/run.js';
import { workProtectionReminder } from '../lib/rpg/protect_reminder.js';

// One private reminder per shield period (see protect_reminder.js).
export default async function (input) {
  return runLedgerJob(input, workProtectionReminder);
}
