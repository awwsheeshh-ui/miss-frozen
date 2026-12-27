import { db } from 'sdk';
import { sql } from 'sdk/db';
import { sweepClaimReminders } from '../lib/claim_reminder.js';

// Scheduled at 10:00 IST (UTC cron 30 4). One reminder per group per IST day;
// sweepClaimReminders keeps that rule itself (once() key), so reruns are safe.
export default async function () {
  const groups = (await db.all(sql`
    SELECT chat_id AS id FROM known_groups
    WHERE active = 1 AND approved = 1
    ORDER BY chat_id LIMIT 200
  `)) || [];
  let reminded = 0;
  let failed = 0;
  for (const g of groups) {
    try {
      reminded += (await sweepClaimReminders({ id: Number(g.id), type: 'supergroup' })).length;
    } catch (e) {
      failed += 1;
      console.error('[claim reminders]', g.id, e?.message || e);
    }
  }
  return { groups: groups.length, reminded, failed };
}
