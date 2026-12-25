import {
  LIMIT_KINDS,
  LIMIT_WARN_SHARE,
  atThisPace,
  remaining,
  runsOutOn,
  type LimitKind,
  type PlanKind,
} from '@cq/core';

/**
 * The usage meter (step 15 section 4.1; F8-07, F8-08): what a workspace uses of its plan this period, a
 * warning from 80%, and in words what a limit stops and what goes on. The numbers are the metric layer's.
 */

/** What the meter counts: the plan's limits, and the answers, which nothing limits. */
export type MeterKind = LimitKind | 'answers';

export interface MeterInput {
  readonly planName: string;
  readonly planKind: PlanKind;
  readonly agency: boolean;
  readonly period: { readonly start: string; readonly end: string };
  readonly limits: Readonly<Record<LimitKind, number | null>>;
  readonly used: Readonly<Record<LimitKind, number>>;
  readonly answers: number;
}

export interface MeterRow {
  readonly kind: MeterKind;
  readonly label: string;
  readonly used: number;
  /** Null when nothing limits it. */
  readonly limit: number | null;
  /** How much of the limit is used, 0 to 1; null without a limit, or with a limit of none. */
  readonly share: number | null;
  /** `warn` from 80% of the limit, `full` at it. */
  readonly tone: 'ok' | 'warn' | 'full';
  /** Where it is heading at this pace. */
  readonly pace: string;
  /** What is left, or what the limit stops; null while there is plenty. */
  readonly gate: string | null;
}

const count = (n: number): string => Math.round(n).toLocaleString('en-IN');

/** To two figures or so: at this pace is an estimate, and "7,300" says so where "7,312" would not. */
function about(n: number): string {
  const step = n >= 1_000 ? 100 : n >= 100 ? 10 : 1;
  return count(Math.round(n / step) * step);
}

function labelOf(kind: MeterKind, { agency }: MeterInput): string {
  switch (kind) {
    case 'projects':
      return agency ? 'Client projects' : 'Projects';
    case 'prompts':
      return 'Tracked prompts';
    case 'daily_prompts':
      return 'Daily prompts';
    case 'audits':
      return agency ? 'White-label audits' : 'Audits';
    case 'answers':
      return 'Answers collected';
  }
}

function paceOf(kind: LimitKind, input: MeterInput, now: Date): string {
  const { agency, limits, used, period, planKind } = input;
  const limit = limits[kind];
  switch (kind) {
    case 'projects':
      return !agency && limit === 1 ? 'Brand plans track one brand' : `Stays at ${count(used.projects)}`;
    case 'prompts':
      return `Stays at ${count(used.prompts)}`;
    case 'daily_prompts':
      return limit === 0
        ? agency
          ? 'Daily runs come with Agency Growth'
          : 'Not included on this plan'
        : 'Run once a day';
    case 'audits': {
      if (limit === null) return 'Not limited';
      if (limit === 0) return 'Not included on this plan';
      if (used.audits === 0) return 'Plenty left';
      if (used.audits >= limit) return 'All used';
      const out = runsOutOn(limit, used.audits, period, now);
      if (out !== null) return `Runs out around day ${out.day}`;
      // A trial's and a pilot's audits are for its whole length.
      return `Enough for the ${planKind === 'trial' || planKind === 'pilot' ? planKind : 'period'} at this pace`;
    }
  }
}

function gateOf(kind: LimitKind, limit: number | null, used: number, tone: MeterRow['tone']): string | null {
  if (tone === 'warn')
    return `${count(remaining(limit, used) ?? 0)} left${kind === 'audits' ? ' this period' : ''}`;
  if (tone !== 'full' || limit === 0) return null;
  // A place for a project or a prompt is free again once one is archived or paused; an audit is not.
  return kind === 'audits'
    ? 'Limit reached: tracking keeps running; new audits wait for an upgrade or the next period'
    : 'Limit reached: tracking keeps running; new ones wait for an upgrade or a free place';
}

/** The meter's rows, in the order the page shows them. */
export function meterRows(input: MeterInput, now: Date): MeterRow[] {
  const limited = LIMIT_KINDS.map((kind): MeterRow => {
    const limit = input.limits[kind];
    const used = input.used[kind];
    const share = limit === null || limit === 0 ? null : used / limit;
    const tone = share === null || share < LIMIT_WARN_SHARE ? 'ok' : share < 1 ? 'warn' : 'full';
    return {
      kind,
      label: labelOf(kind, input),
      used,
      limit,
      share,
      tone,
      pace: paceOf(kind, input, now),
      gate: gateOf(kind, limit, used, tone),
    };
  });
  const { answers } = input;
  return [
    ...limited,
    {
      kind: 'answers',
      label: labelOf('answers', input),
      used: answers,
      limit: null,
      share: null,
      tone: 'ok',
      pace:
        answers === 0
          ? 'None yet this period'
          : `About ${about(atThisPace(answers, input.period, now))} at this pace`,
      gate: null,
    },
  ];
}
