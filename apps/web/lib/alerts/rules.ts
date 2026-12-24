import { readCheckOutcome, readFinding, shortWords, type CheckOutcome } from '@cq/alerts';
import { ENGINE_NAMES, listWords, plural } from '@cq/audit';
import {
  NEW_BRAND_PROMPTS,
  NEW_BRAND_SHARE,
  NEW_RIVAL_PREVIOUS_SHARE,
  NEW_RIVAL_PREVIOUS_WEEKS,
  QUIET_FROM_HOURS,
  QUIET_UNTIL_HOUR,
  REPEATED_CLAIM_RUNS,
  RUNS_PER_CHECK,
  SOV_DROP_MIN_POINTS,
  SOV_DROP_PREVIOUS_CHECKS,
  type AlertCadence,
  type SwitchedRule,
} from '@cq/core';
import { formatDay } from '../format';
import type { JudgedCheck, SentAlert } from './reads';

/*
 * The rules and channels of a project in words (step 14; F7-07, F7-08, F7-10): what each rule looks for,
 * whether it can judge a check yet, and the last alert that went out about it.
 */

const inHundred = (share: number): number => Math.round(share * 100);

/** What each rule looks for. The numbers are the rules' own: nobody can set them (F7-07). */
export const RULE_TEXTS: Readonly<Record<SwitchedRule, string>> = {
  sov_drop: `At least ${inHundred(SOV_DROP_MIN_POINTS)} points below the previous ${SOV_DROP_PREVIOUS_CHECKS} checks, passes the clustered test, and outside the normal swing. Daily prompts need two drops in a row.`,
  new_rival: `A name outside the rival list reaches ${inHundred(NEW_BRAND_SHARE)}% of answers or ${NEW_BRAND_PROMPTS} prompts after staying under ${inHundred(NEW_RIVAL_PREVIOUS_SHARE)}% for ${NEW_RIVAL_PREVIOUS_WEEKS} weeks.`,
  wrong_fact: `A claim that contradicts the facts sheet in at least ${REPEATED_CLAIM_RUNS} of ${RUNS_PER_CHECK} runs. Prices and plan names rank highest.`,
};

// Learning ---------------------------------------------------------------------------------------------

/** Where the share-of-voice rule stands: judging, or still learning what is normal (F7-08). */
export interface SovReadiness {
  /** What it waits for; null once it judges. */
  readonly learning: string | null;
  /** What still waits while the rest is judged: one engine, or the daily prompts. */
  readonly note: string | null;
}

type Series = CheckOutcome['series'][number];

const waits = ({ checks_left, swing_unknown }: Series): boolean => checks_left > 0 || swing_unknown;

const checksWords = (count: number, cadence: AlertCadence): string =>
  plural(count, cadence === 'daily' ? 'more daily check' : 'more check');

/** "available after 3 more checks", "available once each engine’s normal swing is measured". */
function until(series: Series, cadence: AlertCadence): string {
  const swing = 'each engine’s normal swing is measured';
  if (series.checks_left === 0) return `available once ${swing}`;
  const checks = `available after ${checksWords(series.checks_left, cadence)}`;
  return series.swing_unknown ? `${checks} and once ${swing}` : checks;
}

const seriesName = ({ engine }: Series): string =>
  engine === null ? 'all engines together' : ENGINE_NAMES[engine];

/** One cadence's series: which wait, and for what the soonest of them does. */
function readinessOf(outcome: CheckOutcome, cadence: AlertCadence): SovReadiness {
  const waiting = outcome.series.filter(waits);
  if (waiting.length === 0) return { learning: null, note: null };
  const [soonest] = [...waiting].sort(
    (a, b) => a.checks_left - b.checks_left || Number(a.swing_unknown) - Number(b.swing_unknown),
  );
  if (waiting.length === outcome.series.length) return { learning: until(soonest!, cadence), note: null };
  return {
    learning: null,
    note: `still learning on ${listWords(
      waiting.map((series) =>
        series.checks_left > 0
          ? `${seriesName(series)} (${checksWords(series.checks_left, cadence)})`
          : seriesName(series),
      ),
    )}`,
  };
}

const PROMPTS: Readonly<Record<AlertCadence, string>> = { weekly: 'Weekly prompts', daily: 'Daily prompts' };
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/**
 * What the last checks say about the share-of-voice rule. A project's weekly and daily prompts learn
 * apart (S14-05); before its first check there are 4 weeks to go.
 */
export function sovReadiness(checks: readonly JudgedCheck[]): SovReadiness {
  const read = checks.flatMap(({ cadence, outcome: stored }) => {
    const outcome = readCheckOutcome(stored);
    return outcome && outcome.series.length > 0
      ? [{ cadence, readiness: readinessOf(outcome, cadence) }]
      : [];
  });
  if (read.length === 0)
    return {
      learning: `Available after ${SOV_DROP_PREVIOUS_CHECKS} weeks of checks, once each engine’s normal swing is measured.`,
      note: null,
    };
  const both = read.length > 1;
  const said = (cadence: AlertCadence, text: string): string =>
    both ? `${PROMPTS[cadence]}: ${text}.` : sentence(text);
  const learning = read.filter(({ readiness }) => readiness.learning !== null);
  const allLearn = learning.length === read.length;
  const texts = read.flatMap(({ cadence, readiness }) => {
    const text =
      readiness.learning === null
        ? readiness.note
        : allLearn
          ? readiness.learning
          : `still learning, ${readiness.learning}`;
    return text === null ? [] : [said(cadence, text)];
  });
  const text = texts.length === 0 ? null : texts.join(' ');
  return allLearn ? { learning: text, note: null } : { learning: null, note: text };
}

// The last alert --------------------------------------------------------------------------------------

/** "3 Dec · Google AI Mode 18% → 9%", with when it was closed; "None" before the first. */
export function lastSentWords(sent: SentAlert | null, now: Date): string {
  if (!sent?.told_on) return 'None';
  const finding = readFinding(sent.rule, sent.key, sent.told_facts);
  return [
    formatDay(sent.told_on, now),
    finding ? ` · ${shortWords(finding)}` : '',
    sent.closed_at === null ? '' : ` (closed ${formatDay(sent.closed_at, now)})`,
  ].join('');
}

// Channels --------------------------------------------------------------------------------------------

/**
 * Where a project's alerts go, for the line under its rules (F7-07): to its Slack channel and to the people
 * on its list. While the channel takes no message they come by email, and to the Owner and the Admins when
 * nobody is on the list (S14-26).
 */
export function channelWords(
  slack: { readonly channel: string; readonly works: boolean } | null,
  people: number,
): string {
  const inboxes = people === 0 ? null : `by email to ${plural(people, 'person', 'people')}`;
  if (slack === null) return inboxes ? `goes ${inboxes}` : 'stays in the inbox';
  if (slack.works) return `goes to Slack #${slack.channel}${inboxes ? ` and ${inboxes}` : ''}`;
  return `goes ${inboxes ?? 'by email to the Owner and the Admins'} until Slack takes it in #${slack.channel} again`;
}

// Quiet hours -----------------------------------------------------------------------------------------

const hour = (at: number): string => `${String(at).padStart(2, '0')}:00`;

export interface QuietChoice {
  readonly value: string;
  readonly label: string;
}

/** "21:00 – 09:00" and the other hours to choose from; the empty value is none. */
export const QUIET_CHOICES: readonly QuietChoice[] = [
  ...QUIET_FROM_HOURS.map((from) => ({
    value: String(from),
    label: `${hour(from)} – ${hour(QUIET_UNTIL_HOUR)}`,
  })),
  { value: '', label: 'Off' },
];
