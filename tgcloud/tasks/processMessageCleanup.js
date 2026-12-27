import { processMessageCleanup as run } from '../lib/chat.js';
import { acquireLock, releaseLock } from '../lib/scheduling/jobs.js';

// Scheduled group message cleanup. Single-run lease prevents overlap.
export default async function () {
  if (!(await acquireLock('message_cleanup'))) return { status: 'busy' };
  try {
    return await run(25);
  } finally {
    await releaseLock('message_cleanup');
  }
}
