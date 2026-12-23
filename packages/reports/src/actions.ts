import {
  formatPercent,
  isOpenFix,
  measuredUntil,
  utcDay,
  windowWords,
  type ReportPeriod,
  type VerdictPill,
} from '@cq/core';
import { plainTitle } from './events';
import type { ReportFix } from './input';
import type { ActionLine, ActionsBlock, BeforeAfterLine } from './report';
import { dayBeside, dayOfTime } from './words';

/*
 * What was done for the client, and what moved after it (F6-03, F6-13, F6-16), from the fix list. A
 * before and after says what happened on an action's questions, never that the action did it.
 */

/** The actions listed; the count above them covers all. */
export const ACTIONS_SHOWN = 8;
/** What comes next, in one line. */
export const NEXT_SHOWN = 2;
export const BEFORE_AFTER_SHOWN = 5;

const within = (time: string | null, period: Pick<ReportPeriod, 'from' | 'to'>): boolean =>
  time !== null && dayOfTime(time) >= period.from && dayOfTime(time) < period.to;

/** The day a fix's last weeks are in; it is being measured until then. */
const lastMeasured = (done: string): string => measuredUntil(new Date(done));

/** The actions finished in a period. */
export const doneIn = (fixes: readonly ReportFix[], period: Pick<ReportPeriod, 'from' | 'to'>): number =>
  fixes.filter((fix) => within(fix.done_at, period)).length;

export function reportActions(
  fixes: readonly ReportFix[],
  period: Pick<ReportPeriod, 'from' | 'to'>,
  madeAt: Date,
): ActionsBlock {
  const today = utcDay(madeAt);
  const lines = fixes
    .flatMap((fix) =>
      fix.done_at !== null && (within(fix.done_at, period) || within(fix.won_at, period))
        ? [{ ...fix, done_at: fix.done_at }]
        : [],
    )
    .sort(
      (a, b) =>
        Number(within(b.done_at, period)) - Number(within(a.done_at, period)) ||
        a.done_at.localeCompare(b.done_at) ||
        a.title.localeCompare(b.title),
    )
    .map((fix): ActionLine => {
      const base = {
        title: plainTitle(fix.title),
        owner: fix.owner,
        done: dayBeside(dayOfTime(fix.done_at), period.from),
      };
      if (fix.status === 'won')
        return {
          ...base,
          status: 'won',
          note: fix.won_at === null ? null : `Confirmed ${dayBeside(dayOfTime(fix.won_at), period.from)}`,
        };
      const until = lastMeasured(fix.done_at);
      return fix.questions > 0 && today <= until
        ? { ...base, status: 'measuring', note: `Until ${dayBeside(until, period.from)}` }
        : { ...base, status: 'done', note: null };
    });

  const next = fixes
    .filter((fix) => isOpenFix(fix.status))
    .sort(
      (a, b) =>
        Number(b.status === 'in_progress') - Number(a.status === 'in_progress') ||
        (a.due_on ?? '9999').localeCompare(b.due_on ?? '9999') ||
        a.title.localeCompare(b.title),
    )
    .slice(0, NEXT_SHOWN)
    .map((fix) => {
      const state = fix.status === 'in_progress' ? 'in progress' : 'to do';
      const due = fix.due_on === null ? '' : `, due ${dayBeside(fix.due_on, period.from)}`;
      return `${plainTitle(fix.title)} (${state}${due})`;
    });
  return {
    done: doneIn(fixes, period),
    won: fixes.filter((fix) => fix.status === 'won' && within(fix.won_at, period)).length,
    lines: lines.slice(0, ACTIONS_SHOWN),
    more: Math.max(0, lines.length - ACTIONS_SHOWN),
    next,
  };
}

const TOO_EARLY: VerdictPill = { text: 'Too early to tell', tone: 'none' };
const NO_VERDICT: VerdictPill = { text: 'No verdict', tone: 'none' };

/** The actions whose weeks after were still running in the period, the latest ones, in the order done. */
export function beforeAfterLines(
  fixes: readonly ReportFix[],
  period: Pick<ReportPeriod, 'from' | 'to'>,
  madeAt: Date,
): BeforeAfterLine[] {
  const today = utcDay(madeAt);
  return fixes
    .flatMap((fix) =>
      fix.done_at !== null && fix.evidence !== null && fix.questions > 0
        ? [{ ...fix, done_at: fix.done_at, evidence: fix.evidence }]
        : [],
    )
    .filter((fix) => dayOfTime(fix.done_at) < period.to && lastMeasured(fix.done_at) >= period.from)
    .sort((a, b) => a.done_at.localeCompare(b.done_at) || a.title.localeCompare(b.title))
    .slice(-BEFORE_AFTER_SHOWN)
    .map((fix): BeforeAfterLine => {
      const { before, after, delta, verdict } = fix.evidence;
      const until = lastMeasured(fix.done_at);
      const judged = verdict === 'real_change' || verdict === 'within_normal_swing';
      const over = today > until;
      const share = ({ mentions, runs }: typeof before): number | null =>
        runs === 0 ? null : mentions / runs;
      const [then, now] = [share(before), share(after)];
      return {
        title: plainTitle(fix.title),
        done: dayBeside(dayOfTime(fix.done_at), period.from),
        questions: fix.questions,
        before: before.runs === 0 ? 'No answers' : windowWords(before),
        after:
          judged || over
            ? after.runs === 0
              ? 'No answers'
              : windowWords(after)
            : `Measuring until ${dayBeside(until, period.from)}`,
        verdict,
        pill: judged
          ? verdict === 'real_change'
            ? { text: 'Real change', tone: delta !== null && delta < 0 ? 'worse' : 'better' }
            : { text: 'Within normal swing', tone: 'swing' }
          : over
            ? NO_VERDICT
            : TOO_EARLY,
        shares:
          judged && then !== null && now !== null
            ? { before: formatPercent(then), after: formatPercent(now) }
            : null,
      };
    });
}
