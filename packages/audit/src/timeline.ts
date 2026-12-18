import {
  AUDIT_CLOSE_MINUTE,
  AUDIT_EXTRACTION_TAIL_MINUTES,
  AUDIT_LIVE_MINUTE,
  AUDIT_PAGES_CHECKED,
  ENGINES,
  RUNS_PER_CHECK,
  auditAnswers,
  formatCount,
  type AuditState,
} from '@cq/core';
import { AI_CRAWLERS } from './crawlers';

/**
 * The audit's clock (step 10 section 4.1; F1-08, F1-09, F1-19): what the worker does next, given how
 * far the answers have come. It is read every few seconds from the database, so a worker that
 * restarts mid-audit carries on where the rows stand. The minutes count from the moment the audit
 * was run; editing the questions does not use them up.
 */

const MINUTE = 60_000;

/** Home, about, pricing, services and contact (`KEY_PAGES`); a number here, since browsers load this file. */
export const KEY_PAGES_READ = 5;

export interface AuditProgress {
  readonly state: AuditState;
  /** When the audit was run: the clock of the 10 minutes. */
  readonly startedAt: Date;
  readonly submittedAt: Date | null;
  /** When the missing answers were asked for again in Live mode. */
  readonly liveAt: Date | null;
  /** When the most-cited pages were first read, ahead of the scoring. */
  readonly pagesAt: Date | null;
  readonly closedAt: Date | null;
  readonly requested: number;
  /** Answers that came back, whatever they say ("no AI Overview" and "no answer" included). */
  readonly answered: number;
  /** Requests that ended without an answer: refused, or failed twice. */
  readonly failed: number;
  /** Of the answers that came back, those extracted or with nothing to extract. */
  readonly extracted: number;
}

/**
 * - `prepare`: read the site, check its crawlers and facts, draft the questions;
 * - `submit`: ask the engines;
 * - `live`: ask again for what is missing, in Live mode;
 * - `pages`: start reading the most-cited pages while the last answers come in;
 * - `close`: no more answers count;
 * - `score`: compute, rank, word the fixes and publish.
 */
export type AuditStep = 'prepare' | 'submit' | 'live' | 'pages' | 'close' | 'score';

/** Share of the answers that must be read before their most-cited pages are worth fetching. */
export const PAGES_FROM_SHARE = 0.8;
/** The pages are started by this minute whatever has come in, so they are read when the audit closes. */
export const PAGES_FROM_MINUTE = 6.5;

/** What is due now; empty when there is nothing to do but wait. */
export function auditSteps(progress: AuditProgress, now: Date): AuditStep[] {
  const minutes = (now.getTime() - progress.startedAt.getTime()) / MINUTE;
  const { requested, answered, failed, extracted } = progress;
  switch (progress.state) {
    case 'drafting':
      return ['prepare'];
    case 'collecting': {
      if (progress.submittedAt === null) return ['submit'];
      const onTheWay = requested - answered - failed;
      // A failed request is missing too until it has had its Live try.
      const missing = progress.liveAt === null ? requested - answered : onTheWay;
      if (minutes >= AUDIT_CLOSE_MINUTE) return ['close'];
      if (missing <= 0) return extracted >= answered ? ['close'] : pagesStep(progress, minutes);
      const live = progress.liveAt === null && (minutes >= AUDIT_LIVE_MINUTE || onTheWay <= 0);
      return [...(live ? (['live'] as const) : []), ...pagesStep(progress, minutes)];
    }
    case 'scoring': {
      const waited =
        progress.closedAt === null
          ? Number.POSITIVE_INFINITY
          : (now.getTime() - progress.closedAt.getTime()) / MINUTE;
      // The last answers are still being read: wait for them, but not for long.
      return extracted >= answered || waited >= AUDIT_EXTRACTION_TAIL_MINUTES ? ['score'] : [];
    }
    default:
      return [];
  }
}

function pagesStep(progress: AuditProgress, minutes: number): AuditStep[] {
  if (progress.pagesAt !== null || progress.extracted === 0) return [];
  const read = progress.extracted / progress.requested;
  return read >= PAGES_FROM_SHARE || minutes >= PAGES_FROM_MINUTE ? ['pages'] : [];
}

/**
 * An audit that got fewer than half of its answers says too little to show a prospect: it fails, and
 * does not count against the plan. One engine missing altogether still leaves three quarters.
 */
export const MIN_RETURNED_SHARE = 0.5;

export const enoughAnswers = (requested: number, returned: number): boolean =>
  requested > 0 && returned / requested >= MIN_RETURNED_SHARE;

// The progress view --------------------------------------------------------------------------------

/** Seconds from the start at which each stage ended, as the worker notes them; absent until then. */
export interface AuditTimes {
  readonly drafted?: number;
  readonly submitted?: number;
  readonly site?: number;
  readonly live?: number;
  readonly live_done?: number;
  readonly closed?: number;
  readonly extracted?: number;
  readonly pages?: number;
  readonly scored?: number;
  readonly published?: number;
}

export type StageState = 'done' | 'running' | 'waiting' | 'not_needed';

export interface Stage {
  readonly key: string;
  readonly name: string;
  readonly detail: string;
  readonly state: StageState;
  /** Seconds from the start at which it ended. */
  readonly at: number | null;
}

export interface StagesInput {
  readonly state: AuditState;
  readonly questions: number;
  readonly requested: number;
  readonly answered: number;
  readonly extracted: number;
  readonly times: AuditTimes;
  readonly seconds: number;
  /** "in your branding", or in ours on the Free plan. */
  readonly whiteLabel: boolean;
}

const STATE_ORDER: readonly AuditState[] = ['drafting', 'review', 'collecting', 'scoring', 'published'];

/** The stages a person watches while the audit runs, with what each does and when it ended. */
export function auditStages(input: StagesInput): Stage[] {
  const { state, times, requested, answered, extracted, seconds } = input;
  const reached = (wanted: AuditState): boolean => STATE_ORDER.indexOf(state) >= STATE_ORDER.indexOf(wanted);
  const stage = (
    key: string,
    name: string,
    detail: string,
    at: number | undefined,
    running: boolean,
    notNeeded = false,
  ): Stage => ({
    key,
    name,
    detail,
    state: at !== undefined ? 'done' : notNeeded ? 'not_needed' : running ? 'running' : 'waiting',
    at: at ?? null,
  });
  const answers = input.questions > 0 ? auditAnswers(input.questions) : 0;
  const minutes = seconds / 60;
  return [
    stage(
      'questions',
      'Questions drafted',
      input.questions > 0
        ? `${input.questions} buyer questions across five intents`
        : 'Reading the home, about and pricing pages',
      times.drafted,
      state === 'drafting',
    ),
    stage(
      'site',
      'Site checks',
      `robots.txt for ${AI_CRAWLERS.length} AI crawlers · ${KEY_PAGES_READ} key pages read · facts noted for the wrong-fact check`,
      times.site,
      state === 'drafting',
    ),
    stage(
      'submit',
      'Submitted to the priority queue',
      answers > 0
        ? `${formatCount(answers)} tasks, each tagged with its audit, question, engine and run`
        : `Every question on ${ENGINES.length} engines, ${RUNS_PER_CHECK} times each`,
      times.submitted,
      state === 'collecting',
    ),
    stage(
      'collect',
      'Collecting answers',
      requested > 0
        ? `${formatCount(answered)} of ${formatCount(requested)} answers in`
        : 'Each answer is fetched as soon as it is ready',
      times.closed,
      state === 'collecting' && times.submitted !== undefined,
    ),
    stage(
      'live',
      `Straggler rule at minute ${AUDIT_LIVE_MINUTE}`,
      `Answers still missing are asked for again in Live mode; the audit closes by minute ${AUDIT_CLOSE_MINUTE} and shows what came back`,
      times.live_done,
      times.live !== undefined ||
        (state === 'collecting' && minutes >= AUDIT_LIVE_MINUTE && answered < requested),
      times.closed !== undefined,
    ),
    stage(
      'extract',
      'Extracting brands and sources',
      extracted > 0
        ? `${formatCount(extracted)} answers read: brands in order, sentiment, phrases and claims`
        : 'Brands in order, sentiment, phrases and claims, from each answer',
      times.extracted,
      extracted > 0 && !reached('published'),
    ),
    stage(
      'pages',
      `Checking the ${AUDIT_PAGES_CHECKED} most-cited pages`,
      'Pages that list rivals but not the prospect, with the passage as proof',
      times.pages,
      state === 'scoring',
    ),
    stage(
      'score',
      'Scoring and ranking fixes',
      'Share of voice, mention rate, question wins, and five fixes tied to the questions they should move',
      times.scored,
      state === 'scoring' && times.pages !== undefined,
    ),
    stage(
      'publish',
      'Publishing',
      `Web report and PDF ${input.whiteLabel ? 'in your branding' : 'in our branding'}`,
      times.published,
      times.scored !== undefined && !reached('published'),
    ),
  ];
}

/** "7m 42s", for how long an audit took. */
export function elapsedWords(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return minutes === 0 ? `${whole}s` : `${minutes}m ${String(whole % 60).padStart(2, '0')}s`;
}

/** Why an audit stopped, for the person who ran it. It never says which supplier failed. */
export const AUDIT_FAILURES = {
  site: 'We could not read the site well enough to draft questions, and no category template fitted.',
  answers: 'Too few answers came back from the engines to say anything reliable.',
  paused: 'Collecting answers is paused on our side. We have been told, and will fix it.',
  stopped: 'Something went wrong on our side while the audit ran.',
} as const;
export type AuditFailure = keyof typeof AUDIT_FAILURES;

export const failureWords = (failure: string | null): string =>
  `${AUDIT_FAILURES[(failure ?? 'stopped') as AuditFailure] ?? AUDIT_FAILURES.stopped} This audit does not count against your plan.`;
