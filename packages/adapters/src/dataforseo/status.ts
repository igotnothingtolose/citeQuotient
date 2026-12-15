/**
 * DataForSEO status codes and what the pipeline does with each (step 04 section 4.5, SP-15).
 * Codes are read per task: a call can succeed (20000) while one of its tasks fails.
 */
export const STATUS = {
  OK: 20000,
  TASK_CREATED: 20100,
  TASK_HANDED: 40601,
  TASK_IN_QUEUE: 40602,
  SEARCH_ENGINE_ERROR: 40101,
  NO_RESULTS: 40102,
  PAYMENT_REQUIRED: 40200,
  DUPLICATE_TASK_LIMIT: 40205,
  IP_NOT_WHITELISTED: 40207,
  INSUFFICIENT_FUNDS: 40210,
} as const;

/**
 * - `continue`: OK or task created;
 * - `wait`: still queued, fetch again later;
 * - `retry_once`: search engine error, post a second attempt once;
 * - `no_answer`: no results, store "no answer" and never retry (it may still be billed);
 * - `back_off`: the hourly duplicate-task limit, reschedule later;
 * - `pause`: balance too low, pause every submission, block new audits and alert us;
 * - `ip_blocked`: our address is not on the allow-list, alert us;
 * - `fail`: anything else, which ends the task as an error.
 */
export type StatusAction =
  'continue' | 'wait' | 'retry_once' | 'no_answer' | 'back_off' | 'pause' | 'ip_blocked' | 'fail';

export function statusAction(code: number | null | undefined): StatusAction {
  switch (code) {
    case STATUS.OK:
    case STATUS.TASK_CREATED:
      return 'continue';
    case STATUS.TASK_HANDED:
    case STATUS.TASK_IN_QUEUE:
      return 'wait';
    case STATUS.SEARCH_ENGINE_ERROR:
      return 'retry_once';
    case STATUS.NO_RESULTS:
      return 'no_answer';
    case STATUS.DUPLICATE_TASK_LIMIT:
      return 'back_off';
    case STATUS.PAYMENT_REQUIRED:
    case STATUS.INSUFFICIENT_FUNDS:
      return 'pause';
    case STATUS.IP_NOT_WHITELISTED:
      return 'ip_blocked';
    default:
      return 'fail';
  }
}
