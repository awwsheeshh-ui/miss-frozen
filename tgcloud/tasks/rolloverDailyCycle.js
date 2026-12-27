import { expireOldDailyMissions } from '../lib/daily.js';

// Scheduled at IST midnight (UTC cron 30 18). Expires earlier IST cycles.
export default async function () {
  return { expired: await expireOldDailyMissions() };
}
