import { countOf, daysLeft, type LimitKind, type PlanKind } from '@cq/core';
import { cache } from 'react';
import type { PlanRow, PlanUsageRow, WorkspaceRow } from '../supabase/database';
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

export async function fetchPlanUsage(supabase: AppSupabase, workspaceId: string): Promise<PlanUsage> {
  const { data, error } = await supabase.rpc('plan_usage', { p_workspace_id: workspaceId });
  const [row] = data ?? [];
  if (error || !row) throw new Error(`Could not read the workspace's plan: ${error?.message ?? 'no row'}`);
  return toPlanUsage(row);
}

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

/** What the sidebar says under the workspace's name, as the prototype does: "Trial · 14 days left". */
export function planLabel(usage: PlanUsage, now: Date): string {
  if (!usage.planId || !usage.planName) return 'No plan yet';
  if (usage.kind === 'trial' || usage.kind === 'pilot') {
    const name = usage.kind === 'trial' ? 'Trial' : 'Pilot';
    if (usage.ended || !usage.endsAt) return `${name} ended`;
    return `${name} · ${days(daysLeft(usage.endsAt, now))} left`;
  }
  return usage.planName;
}

export interface PlanNotice {
  readonly tone: 'info' | 'warn';
  readonly icon: 'info' | 'warn' | 'clock';
  readonly title: string;
  readonly text: string;
  /** Whether the person can act on it: only the Owner chooses plans. */
  readonly choosePlan: boolean;
}

/**
 * The banner above every page of a workspace without a plan, on a trial or a pilot, or whose trial
 * or pilot has ended: tracking pauses then, and nothing is deleted (section 4.8, FD-10).
 */
export function planNotice(usage: PlanUsage, now: Date, isOwner: boolean): PlanNotice | null {
  if (!usage.planId) {
    return isOwner
      ? {
          tone: 'info',
          icon: 'info',
          title: 'Choose a plan to start.',
          text: 'Projects can be added once the workspace has a plan. The 14-day trial needs no card.',
          choosePlan: true,
        }
      : {
          tone: 'info',
          icon: 'info',
          title: 'This workspace has no plan yet.',
          text: 'Its Owner chooses one; projects can be added after that.',
          choosePlan: false,
        };
  }
  if (usage.kind !== 'trial' && usage.kind !== 'pilot') return null;
  const name = usage.kind === 'trial' ? 'trial' : 'pilot';
  if (usage.ended || !usage.endsAt) {
    return {
      tone: 'warn',
      icon: 'warn',
      title: `Your ${name} has ended.`,
      text: isOwner
        ? 'Tracking is paused and your data is kept. Choose a plan to start again.'
        : 'Tracking is paused and your data is kept until the Owner chooses a plan.',
      choosePlan: isOwner,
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
        choosePlan: isOwner,
      }
    : {
        tone: 'info',
        icon: 'clock',
        title: `Pilot: ${left} left.`,
        text: 'Choose a plan any time to keep your data; nothing is deleted when the pilot ends.',
        choosePlan: isOwner,
      };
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
