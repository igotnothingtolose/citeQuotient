import {
  addDays,
  dayOf,
  KEEP_DAYS,
  lastDayOf,
  longDay,
  overdueDays,
  periodWords,
  PROVIDER_RETRY_DAYS,
  shortDay,
  type Day,
  type Period,
  type SubscriptionStatus,
} from '@cq/billing';
import { countOf, daysLeft, type LimitKind, type PlanKind } from '@cq/core';
import { cache } from 'react';
import type { PlanRow, PlanStandingRow, PlanUsageRow, WorkspaceRow } from '../supabase/database';
import { createClient, type AppSupabase } from '../supabase/server';
import { messageForHint } from './messages';

export * from './plan-prices';

/**
 * Plans and what a workspace uses of its plan (step 07 sections 4.1, 4.3, 4.4 and 4.8; F8-20).
 * The plans are rows of the plans table, read with the visitor's own session or none: /pricing,
 * sign-up's Plan step and the billing page all show the same rows, so a price changed there shows
 * everywhere without a release (FD-02).
 */

export async function fetchPlans(supabase: AppSupabase): Promise<PlanRow[]> {
  const { data, error } = await supabase.from('plans').select('*').order('sort');
  if (error) throw new Error(`Could not read the plans: ${error.message}`);
  return data;
}

// A workspace's plan ------------------------------------------------------------------------------

export interface PlanUsage {
  readonly planId: string | null;
  readonly planName: string | null;
  readonly kind: PlanKind | null;
  readonly tracking: boolean;
  readonly whiteLabel: boolean;
  readonly startedAt: string | null;
  readonly endsAt: string | null;
  readonly ended: boolean;
  readonly limits: Readonly<Record<LimitKind, number | null>>;
  readonly used: Readonly<Record<LimitKind, number>>;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
}

export function toPlanUsage(row: PlanUsageRow): PlanUsage {
  return {
    planId: row.plan_id,
    planName: row.plan_name,
    kind: row.kind,
    tracking: row.tracking ?? false,
    whiteLabel: row.white_label ?? false,
    startedAt: row.started_at,
    endsAt: row.ends_at,
    ended: row.ended ?? false,
    limits: {
      projects: row.projects_limit,
      prompts: row.prompts_limit,
      daily_prompts: row.daily_prompts_limit,
      audits: row.audits_limit,
    },
    used: {
      projects: row.projects_used,
      prompts: row.prompts_used,
      daily_prompts: row.daily_prompts_used,
      audits: row.audits_used,
    },
    periodStart: row.period_start,
    periodEnd: row.period_end,
  };
}

/** A workspace's own usage: with the answers collected this period, and how a plan it pays for stands. */
export interface WorkspaceUsage extends PlanUsage {
  readonly answers: number;
  readonly status: SubscriptionStatus | null;
  readonly pastDueSince: string | null;
  readonly pausedAt: string | null;
  readonly closesAt: string | null;
  /** When a plan that was cancelled stops; null while it goes on. */
  readonly cancelsAt: string | null;
  /** Whether the renewal that was not paid is still being charged to a saved payment method. */
  readonly chargedAgain: boolean;
}

export const toWorkspaceUsage = (row: PlanUsageRow & PlanStandingRow): WorkspaceUsage => ({
  ...toPlanUsage(row),
  answers: row.answers_used,
  status: row.status,
  pastDueSince: row.past_due_since,
  pausedAt: row.paused_at,
  closesAt: row.closes_at,
  cancelsAt: row.cancels_at,
  chargedAgain: row.charged_again,
});

export async function fetchPlanUsage(supabase: AppSupabase, workspaceId: string): Promise<WorkspaceUsage> {
  const { data, error } = await supabase.rpc('plan_usage', { p_workspace_id: workspaceId });
  const [row] = data ?? [];
  if (error || !row) throw new Error(`Could not read the workspace's plan: ${error?.message ?? 'no row'}`);
  return toWorkspaceUsage(row);
}

// The plan's period. Its days are billing's (S15-02): one that is paid for starts at midnight in India,
// which is still the day before in UTC.

/** The period the plan's usage counts in; null before a plan. */
export const planPeriod = ({ periodStart, periodEnd }: PlanUsage): Period | null =>
  periodStart && periodEnd ? { start: new Date(periodStart), end: new Date(periodEnd) } : null;

/** "21 Nov – 20 Dec 2026"; empty before a plan. */
export function planPeriodWords(usage: PlanUsage): string {
  const period = planPeriod(usage);
  return period ? periodWords(period) : '';
}

/** The day a moment of a plan falls on: "21 Dec 2026". */
export const planDay = (iso: string): string => longDay(dayOf(new Date(iso)));

/** Once per request, however many layouts and pages ask. */
export const getPlanUsage = cache(async (workspaceId: string) =>
  fetchPlanUsage(await createClient(), workspaceId),
);

export type ChoosePlanResult =
  { readonly ok: true; readonly workspace: WorkspaceRow } | { readonly ok: false; readonly error: string };

/** Sign-up's Plan step: the Owner starts the trial or the Free plan (paid plans start with payment). */
export async function choosePlan(
  supabase: AppSupabase,
  workspaceId: string,
  planId: string,
): Promise<ChoosePlanResult> {
  const { data, error } = await supabase.rpc('choose_plan', {
    p_workspace_id: workspaceId,
    p_plan_id: planId,
  });
  if (error || !data) return { ok: false, error: messageForHint(error?.hint) };
  return { ok: true, workspace: data };
}

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * What the sidebar says under the workspace's name, as the prototype does: "Trial · 14 days left",
 * "Agency Starter · cancels 20 Dec".
 */
export function planLabel(
  usage: PlanUsage & Partial<Pick<WorkspaceUsage, 'status' | 'cancelsAt'>>,
  now: Date,
): string {
  const { planId, planName, kind, endsAt, status, cancelsAt } = usage;
  if (!planId || !planName) return 'No plan yet';
  if (kind === 'trial' || kind === 'pilot') {
    const name = kind === 'trial' ? 'Trial' : 'Pilot';
    if (usage.ended || !endsAt) return `${name} ended`;
    return `${name} · ${days(daysLeft(endsAt, now))} left`;
  }
  if (status === 'past_due') return `${planName} · payment overdue`;
  if (status === 'paused') return `${planName} · paused`;
  if (status === 'cancelled') return `${planName} · ended`;
  return cancelsAt ? `${planName} · cancels ${shortDay(lastDayOf({ end: new Date(cancelsAt) }))}` : planName;
}

export interface PlanNotice {
  readonly tone: 'info' | 'warn' | 'bad';
  readonly icon: 'info' | 'warn' | 'clock';
  readonly title: string;
  readonly text: string;
  /** The button for the Owner, who alone chooses and pays; null for everybody else. */
  readonly button: string | null;
}

const CHOOSE = 'Choose a plan';

/**
 * The banner above every page of a workspace whose tracking has not started, ends soon, or stops unless
 * somebody acts: without a plan, on a trial or a pilot (step 07 section 4.8, FD-10), with a renewal that
 * was not paid, and after a plan was paused or ended (step 15 sections 4.7 and 4.8; F8-13, F8-14).
 */
export function planNotice(usage: WorkspaceUsage, now: Date, isOwner: boolean): PlanNotice | null {
  if (!usage.planId) {
    return isOwner
      ? {
          tone: 'info',
          icon: 'info',
          title: 'Choose a plan to start.',
          text: 'Projects can be added once the workspace has a plan. The 14-day trial needs no card.',
          button: CHOOSE,
        }
      : {
          tone: 'info',
          icon: 'info',
          title: 'This workspace has no plan yet.',
          text: 'Its Owner chooses one; projects can be added after that.',
          button: null,
        };
  }
  if (usage.kind !== 'trial' && usage.kind !== 'pilot') return stoppingNotice(usage, now, isOwner);
  const button = isOwner ? CHOOSE : null;
  const name = usage.kind === 'trial' ? 'trial' : 'pilot';
  if (usage.ended || !usage.endsAt) {
    return {
      tone: 'warn',
      icon: 'warn',
      title: `Your ${name} has ended.`,
      text: isOwner
        ? 'Tracking is paused and your data is kept. Choose a plan to start again.'
        : 'Tracking is paused and your data is kept until the Owner chooses a plan.',
      button,
    };
  }
  const left = days(daysLeft(usage.endsAt, now));
  const projects = usage.limits.projects;
  const allowance =
    projects === 1 ? 'One project' : projects === null ? 'Projects' : countOf('projects', projects);
  return usage.kind === 'trial'
    ? {
        tone: 'info',
        icon: 'clock',
        title: `Trial: ${left} left.`,
        text: `${allowance}, no card needed. Choose a plan any time to keep your data.`,
        button,
      }
    : {
        tone: 'info',
        icon: 'clock',
        title: `Pilot: ${left} left.`,
        text: 'Choose a plan any time to keep your data; nothing is deleted when the pilot ends.',
        button,
      };
}

/** A paid plan that stops soon or has stopped; null for one that goes on. */
function stoppingNotice(usage: WorkspaceUsage, now: Date, isOwner: boolean): PlanNotice | null {
  const { status, planName, pastDueSince, closesAt, chargedAgain } = usage;
  if (status === 'past_due' && pastDueSince) {
    const { failed, emails, pause } = overdueDays(new Date(pastDueSince));
    const pauses = `tracking pauses on ${shortDay(pause)}`;
    if (!isOwner)
      return {
        tone: 'bad',
        icon: 'warn',
        title: 'The last renewal is not paid yet.',
        text: `If it stays that way, ${pauses}. The Owner can pay it on Usage and billing.`,
        button: null,
      };
    const today = dayOf(now);
    const asked = addDays(failed, Math.max(...PROVIDER_RETRY_DAYS));
    const toCome = emails.filter((day) => day >= today);
    const mails = toCome.length > 0 ? `e email you on ${dayList(toCome)}.` : null;
    const unless = `If it still isn’t paid, ${pauses}; your data is kept for ${KEEP_DAYS} days.`;
    return chargedAgain && today <= asked
      ? {
          tone: 'bad',
          icon: 'warn',
          title: `Payment failed on ${shortDay(failed)}.`,
          text: `Your bank is asked again each day until ${shortDay(asked)}${mails ? `, and w${mails}` : '.'} ${unless}`,
          button: 'Update payment',
        }
      : {
          tone: 'bad',
          icon: 'warn',
          title: `The renewal of ${shortDay(failed)} is not paid yet.`,
          text: `${mails ? `W${mails} ` : ''}${unless}`,
          button: 'Pay the renewal',
        };
  }
  if (status !== 'paused' && status !== 'cancelled') return null;
  const kept = closesAt ? `Your data is kept until ${planDay(closesAt)}` : 'Your data is kept';
  const next = isOwner
    ? `${kept}; choose a plan to go on where you stopped.`
    : `${kept}, and tracking starts again once the Owner chooses a plan.`;
  return {
    tone: 'warn',
    icon: 'warn',
    title: status === 'paused' ? 'Tracking is paused.' : `${planName ?? 'Your plan'} has ended.`,
    text:
      status === 'paused'
        ? `The renewal of ${planName} was not paid. ${next}`
        : `Tracking has stopped. ${next}`,
    button: isOwner ? CHOOSE : null,
  };
}

/** "22, 24 and 28 Dec"; "30 Dec, 1 and 5 Jan" where the month changes between them. */
export function dayList(listed: readonly Day[]): string {
  const words = listed.map((day, index) => {
    const next = listed[index + 1];
    const [date, month] = shortDay(day).split(' ');
    return next && shortDay(next).split(' ')[1] === month ? date : `${date} ${month}`;
  });
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** "4 of 5 client projects", "22 of 100 prompts", "3 audits, not limited" for the billing page. */
export function usageLine(kind: LimitKind, usage: PlanUsage, agency: boolean): string {
  const limit = usage.limits[kind];
  const used = usage.used[kind];
  if (limit === null) return `${countOf(kind, used, agency)}, not limited`;
  return `${used.toLocaleString('en-IN')} of ${countOf(kind, limit, agency)}`;
}

/** "3 of 5 projects used on Agency Starter", as the prototype heads guided setup. */
export function projectsUsed(usage: PlanUsage): string | null {
  const limit = usage.limits.projects;
  if (!usage.planName || limit === null) return null;
  return `${usage.used.projects} of ${limit} projects used on ${usage.planName}`;
}
