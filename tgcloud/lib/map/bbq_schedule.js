/**
 * Pure BBQ / Hot Springs recovery timing. No SDK import, so the scheduling
 * layer can use it without a cycle.
 *
 * Recovery is timestamp-based: chakra arrives in BBQ_RECOVERY_AMOUNT ticks every
 * BBQ_RECOVERY_INTERVAL_SEC, counted from last_recovery_at. The completion time
 * is the tick at which the pool reaches MAX_CHAKRA. No per-character periodic
 * writes are needed: the session is settled once, at that time, by a job.
 */
import { BBQ_RECOVERY_INTERVAL_SEC, BBQ_RECOVERY_AMOUNT, MAX_CHAKRA } from './constants.js';

export function bbqCompletionAt(lastRecoveryAt, chakra) {
  const need = Math.max(0, MAX_CHAKRA - Number(chakra || 0));
  const ticks = Math.ceil(need / BBQ_RECOVERY_AMOUNT);
  return Number(lastRecoveryAt) + ticks * BBQ_RECOVERY_INTERVAL_SEC;
}
