import { EXPORT_KEPT_DAYS } from '@cq/billing';
import {
  EXPORTED_METRICS,
  metricRowOf,
  type FixPriority,
  type FixStatus,
  type FixType,
  type Language,
  type Market,
  type MetricRow,
  type PromptSchedule,
  type ReportKind,
  type StoredMetricValue,
} from '@cq/core';
import { atomic, HOUR_MS, iso, MINUTE_MS, type Db } from './db';

/**
 * The copy of its data that a workspace's Owner asked for (step 15 section 4.7; F8-13, SP-33): the next one
 * to make, what goes into it, and what became of it. No answer of an engine is read here.
 */

/** A worker that has not finished by then was stopped halfway. */
const TAKEN_FOR_MS = 30 * MINUTE_MS;
/** An attempt that failed is repeated after this. */
const AGAIN_AFTER_MS = 2 * MINUTE_MS;
export const EXPORT_ATTEMPTS = 3;

export interface ExportToMake {
  /** Names its file. */
  readonly id: string;
  readonly workspaceId: string;
  /** From 1; past `EXPORT_ATTEMPTS` when the last attempt was stopped halfway too. */
  readonly attempt: number;
}

/** Takes the copy that has waited longest. */
export async function claimDataExport(db: Db, now: Date): Promise<ExportToMake | null> {
  const [row] = await db<{ id: string; workspace_id: string; attempt: number }[]>`
    with next as (
      select e.workspace_id from public.data_exports e
      where e.state = 'requested' and e.due_at <= ${iso(now)}
      order by e.requested_at, e.workspace_id
      limit 1
      for update skip locked)
    update public.data_exports e
    set due_at = ${iso(new Date(now.getTime() + TAKEN_FOR_MS))}, attempts = least(e.attempts + 1, 1000)
    from next where e.workspace_id = next.workspace_id
    returning e.id, e.workspace_id, e.attempts::int as attempt`;
  return row ? { id: row.id, workspaceId: row.workspace_id, attempt: row.attempt } : null;
}

/**
 * Its file is stored, so the Owner can download it. False when the workspace was deleted meanwhile, which
 * could not know of the file: it is then put down for removal.
 */
export async function finishDataExport(
  db: Db,
  { id }: Pick<ExportToMake, 'id'>,
  file: { readonly key: string; readonly bytes: number },
  now: Date,
): Promise<boolean> {
  return atomic(db, async (tx) => {
    const ready = await tx`
      update public.data_exports set state = 'ready', finished_at = ${iso(now)}, bytes = ${file.bytes}
      where id = ${id} and state = 'requested'`;
    if (ready.count === 1) return true;
    const kept = await tx`select 1 from public.data_exports where id = ${id}`;
    if (kept.length === 0)
      await tx`insert into private.files_to_delete (key) values (${file.key}) on conflict (key) do nothing`;
    return false;
  });
}

/** An attempt that failed: another follows in a few minutes, or it is given up. True when it is given up. */
export async function failDataExport(
  db: Db,
  { id, attempt }: Pick<ExportToMake, 'id' | 'attempt'>,
  now: Date,
): Promise<boolean> {
  if (attempt < EXPORT_ATTEMPTS) {
    await db`
      update public.data_exports set due_at = ${iso(new Date(now.getTime() + AGAIN_AFTER_MS))}
      where id = ${id} and state = 'requested'`;
    return false;
  }
  const given = await db`
    update public.data_exports set state = 'failed', finished_at = ${iso(now)}
    where id = ${id} and state = 'requested'`;
  return given.count === 1;
}

/** Removes the copies that were finished a week ago, their files with them; how many. */
export async function dropOldExports(db: Db, now: Date): Promise<number> {
  const since = new Date(now.getTime() - EXPORT_KEPT_DAYS * 24 * HOUR_MS);
  const gone = await db`delete from public.data_exports where finished_at <= ${iso(since)}`;
  return gone.count;
}

// What goes into it --------------------------------------------------------------------------------

export interface ExportedProject {
  readonly id: string;
  readonly brand: string;
  /** Its own domains, the main one first. */
  readonly domains: string[];
  /** What else the brand is called in answers, its sub-brands' names among them. */
  readonly names: string[];
  readonly rivals: string[];
  readonly market: Market;
  readonly language: Language;
  readonly status: 'active' | 'paused' | 'archived';
  readonly created_at: Date;
}

/** Everything the workspace tracks or tracked. An audit's own project is one of the reports. */
export async function exportedProjects(db: Db, workspaceId: string): Promise<ExportedProject[]> {
  return await db<ExportedProject[]>`
    select p.id, p.brand_name as brand, p.market, p.language, p.status, p.created_at,
           array(select d.domain from public.project_domains d where d.project_id = p.id
                 order by d.is_primary desc, d.domain) as domains,
           array(select n.name from (
                   select b.name from public.brands b where b.project_id = p.id and b.role = 'client'
                   union
                   select a.alias from public.brands b join public.brand_aliases a on a.brand_id = b.id
                   where b.project_id = p.id and b.role = 'client') n
                 where n.name <> p.brand_name order by n.name) as names,
           array(select b.name from public.brands b
                 where b.project_id = p.id and b.role = 'rival' and b.parent_brand_id is null
                 order by b.name) as rivals
    from public.projects p
    where p.workspace_id = ${workspaceId} and p.kind = 'tracking'
    order by lower(p.brand_name), p.market, p.language, p.created_at, p.id`;
}

export interface ExportedPrompt {
  readonly project_id: string;
  readonly text: string;
  readonly intent: string;
  readonly language: Language;
  readonly country: Market;
  readonly schedule: PromptSchedule;
  readonly status: 'active' | 'paused';
  readonly is_branded: boolean;
  readonly version: number;
  readonly created_at: Date;
}

/** The prompts of its projects, each as it is worded now. */
export async function exportedPrompts(db: Db, workspaceId: string): Promise<ExportedPrompt[]> {
  return await db<ExportedPrompt[]>`
    select q.project_id, q.text, q.intent, q.language, q.country, q.schedule, q.status, q.is_branded, q.version,
           q.created_at
    from public.prompts q join public.projects p on p.id = q.project_id
    where p.workspace_id = ${workspaceId} and p.kind = 'tracking' and q.superseded_at is null
    order by q.created_at, q.id`;
}

export interface ExportedFix {
  readonly project_id: string;
  readonly type: FixType;
  readonly title: string;
  readonly page_url: string | null;
  readonly finding_note: string | null;
  readonly priority: FixPriority;
  readonly status: FixStatus;
  /** The role and the person it is given to, as the fix list names them; empty when nobody is. */
  readonly owner: string;
  readonly due_on: string | null;
  readonly notes: string;
  /** `FixBrief` in `@cq/source-gaps`. */
  readonly brief: unknown;
  readonly created_at: Date;
  readonly done_at: Date | null;
  readonly won_at: Date | null;
  readonly won_note: string | null;
}

export async function exportedFixes(db: Db, workspaceId: string): Promise<ExportedFix[]> {
  return await db<ExportedFix[]>`
    select f.project_id, f.type, f.title, f.page_url, f.finding_note, f.priority, f.status,
           concat_ws(' · ', nullif(btrim(f.owner_role), ''),
                     coalesce(nullif(btrim(coalesce(u.raw_user_meta_data->>'full_name',
                                                    u.raw_user_meta_data->>'name')), ''),
                              split_part(lower(u.email), '@', 1))) as owner,
           f.due_on::text as due_on, f.notes, f.brief, f.created_at, f.done_at, f.won_at, f.won_note
    from public.fixes f
    -- Somebody who has left the team is not named to it any more.
    left join public.members m
      on m.workspace_id = f.workspace_id and m.user_id = f.owner_id and m.status = 'active'
    left join auth.users u on u.id = m.user_id
    where f.workspace_id = ${workspaceId}
    order by f.created_at, f.id`;
}

export interface ExportedReport {
  readonly kind: ReportKind | 'audit';
  readonly brand: string;
  /** Its own title, as it is printed; null for an audit. */
  readonly title: string | null;
  readonly domain: string | null;
  readonly market: Market;
  /** Of its period; null for an audit. */
  readonly first_day: string | null;
  readonly last_day: string | null;
  /** When it went out, or when an audit's report was ready. */
  readonly made_at: Date;
  /** Where its PDF is in our storage. */
  readonly pdf_key: string | null;
}

/** The reports that went out, and the audits. */
export async function exportedReports(db: Db, workspaceId: string): Promise<ExportedReport[]> {
  return await db<ExportedReport[]>`
    select r.kind::text as kind, p.brand_name as brand, r.report->>'title' as title, null as domain, p.market,
           r.period_from::text as first_day, (r.period_to - 1)::text as last_day, r.released_at as made_at,
           case r.pdf_state when 'ready' then r.pdf_key end as pdf_key
    from public.client_reports r join public.projects p on p.id = r.project_id
    where r.workspace_id = ${workspaceId} and r.state = 'released'
    union all
    select 'audit', a.brand_name, null, a.domain, a.market, null, null, a.published_at, a.pdf_key
    from public.audits a
    where a.workspace_id = ${workspaceId} and a.state = 'published'
    order by made_at, brand, kind, first_day`;
}

/** The weeks a project has numbers of, oldest first, and the brands they are about. */
export async function exportedWeeks(
  db: Db,
  projectId: string,
): Promise<{ readonly weeks: string[]; readonly brands: ReadonlyMap<string, string> }> {
  const [weeks, brands] = await Promise.all([
    db<{ week: string }[]>`
      select distinct week::text as week from public.metric_values
      where project_id = ${projectId} and grain = 'week' order by week`,
    db<{ id: string; name: string }[]>`select id, name from public.brands where project_id = ${projectId}`,
  ]);
  return { weeks: weeks.map(({ week }) => week), brands: new Map(brands.map(({ id, name }) => [id, name])) };
}

/** A week's rows as the metric layer stored them, without the words of answers that some have beside them. */
export async function exportedMetrics(db: Db, projectId: string, week: string): Promise<MetricRow[]> {
  const rows = await db<{ row: StoredMetricValue }[]>`
    select to_jsonb(m) || '{"detail": null}' as row
    from public.metric_values m
    where m.project_id = ${projectId} and m.week = ${week}::date and m.grain = 'week'
      and m.metric::text = any(${db.array([...EXPORTED_METRICS])}::text[])`;
  return rows.map(({ row }) => metricRowOf(row));
}
