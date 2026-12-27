import {
  DAILY_CHECK_HOUR_UTC,
  RUNS_PER_CHECK,
  formatCount,
  formatDollars,
  monthlyCost,
  slotHour,
  slotWeekday,
  weeklySlotOf,
} from '@cq/core';
import type { AdminTrackingVolumeRow, WorkspaceType } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';

/*
 * The planned tracking volume on the founders' /admin (step 08 section 7's cost check; F2-18): per
 * project, the prompts the scheduler checks, the answers they make a month and what they are
 * planned to cost, from the metric layer's volume formula. Daily prompts run once a day (FD-05);
 * the requirements size them at 3 runs a day, so that figure is shown beside it. What each account did
 * cost is step 15's (`figures.ts`, F8-07).
 */

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

export interface VolumeLine {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceType: WorkspaceType;
  readonly planName: string | null;
  readonly tracking: boolean;
  readonly projectId: string;
  readonly projectName: string;
  readonly weeklyPrompts: number;
  readonly dailyPrompts: number;
  /** "Tuesday 14:00 UTC": the project's weekly check (F2-06); null without weekly prompts. */
  readonly weeklyCheck: string | null;
  readonly weekday: number;
  /** "17,629" and "$29.97": daily prompts once a day. */
  readonly answers: string;
  readonly cost: string;
  /** The requirements' sizing, daily prompts 3 times a day; null without daily prompts. */
  readonly asSized: { readonly answers: string; readonly cost: string } | null;
  readonly micros: number;
}

const hour = (value: number) => `${String(value).padStart(2, '0')}:00 UTC`;

/** "Tuesday 14:00 UTC" for a project's weekly slot. */
export function weeklyCheckWords(projectId: string): string {
  const slot = weeklySlotOf(projectId);
  return `${WEEKDAYS[slotWeekday(slot)]} ${hour(slotHour(slot))}`;
}

/** Daily checks run at the fixed hour (F2-06). */
export const DAILY_CHECK_WORDS = `every day at ${hour(DAILY_CHECK_HOUR_UTC)}`;

export function volumeLine(row: AdminTrackingVolumeRow): VolumeLine {
  const prompts = { weeklyPrompts: row.weekly_prompts, dailyPrompts: row.daily_prompts };
  const planned = monthlyCost(prompts);
  const sized = monthlyCost({ ...prompts, dailyRuns: RUNS_PER_CHECK });
  return {
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    workspaceType: row.workspace_type,
    planName: row.plan_name,
    tracking: row.tracking,
    projectId: row.project_id,
    projectName: row.project_name,
    weeklyPrompts: row.weekly_prompts,
    dailyPrompts: row.daily_prompts,
    weeklyCheck: row.weekly_prompts > 0 ? weeklyCheckWords(row.project_id) : null,
    weekday: slotWeekday(weeklySlotOf(row.project_id)),
    answers: formatCount(planned.answers),
    cost: formatDollars(planned.micros),
    asSized:
      row.daily_prompts > 0
        ? { answers: formatCount(sized.answers), cost: formatDollars(sized.micros) }
        : null,
    micros: planned.micros,
  };
}

export interface VolumeView {
  readonly lines: readonly VolumeLine[];
  /** Projects the scheduler checks: their plan tracks and they have prompts. */
  readonly tracked: number;
  /** The weekdays their weekly checks fall on. */
  readonly weekdays: number;
  readonly answers: string;
  readonly cost: string;
}

/** The planned volume of every project whose plan tracks; the rest are listed, with nothing planned. */
export function volumeView(rows: readonly AdminTrackingVolumeRow[]): VolumeView {
  const lines = rows.map(volumeLine);
  const tracked = lines.filter((line) => line.tracking && line.weeklyPrompts + line.dailyPrompts > 0);
  const total = tracked.reduce(
    (sum, line) => {
      const planned = monthlyCost({ weeklyPrompts: line.weeklyPrompts, dailyPrompts: line.dailyPrompts });
      return { answers: sum.answers + planned.answers, micros: sum.micros + planned.micros };
    },
    { answers: 0, micros: 0 },
  );
  return {
    lines,
    tracked: tracked.length,
    weekdays: new Set(tracked.filter((line) => line.weeklyPrompts > 0).map((line) => line.weekday)).size,
    answers: formatCount(total.answers),
    cost: formatDollars(total.micros),
  };
}

export async function fetchTrackingVolume(supabase: AppSupabase): Promise<VolumeView> {
  const { data, error } = await supabase.rpc('admin_tracking_volume');
  if (error) throw new Error(`The tracking volume could not be read (${error.code ?? 'error'})`);
  return volumeView(data);
}
