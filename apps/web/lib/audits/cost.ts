import { PRICE_MICROS } from '@cq/adapters';
import { auditEstimateMicros, formatDollars } from '@cq/core';

/*
 * What an audit is expected to cost in data, at list price (F1-16, F1-18), as the prototype shows it
 * before and during a run. What one really cost is the founders' to see.
 */

/** An answer on the priority queue; the four engines cost the same there. */
export const PRIORITY_PRICE_MICROS = PRICE_MICROS.priority.chatgpt;

/** "$0.76" for a 20-question audit. */
export const auditCost = (questions: number): string =>
  formatDollars(auditEstimateMicros(questions, PRIORITY_PRICE_MICROS));
