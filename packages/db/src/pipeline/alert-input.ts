import {
  addDays,
  DAILY_READING_CHECKS,
  metricRowOf,
  SOV_LOOK_BACK_DAYS,
  storedCellOf,
  weekKey,
  type AlertCadence,
  type Engine,
  type FactField,
  type MetricRow,
  type NoiseParams,
  type StoredCell,
  type StoredClaim,
  type StoredMetricValue,
  type SwitchedRule,
} from '@cq/core';
import { atOneMoment, HOUR_MS, iso, json, startOf, type Db } from './db';
import { addWeeks, currentNoiseParams } from './metrics';
import { isTracked } from './sources';

/*
 * What the alert rules read (step 14; F7-01 to F7-04): which checks are ready for them, and a check's
 * numbers and claims beside the ones before it. The rules themselves are `@cq/alerts`'s. Workers and
 * tools only, on the service connection (S03-01).
 */

/** One check of a project, as the rules see it: a week of its weekly prompts, or a day of its daily ones. */
export interface AlertCheckId {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly cadence: AlertCadence;
  /** The Monday of a week's check, or the day of a daily one. */
  readonly check: string;
}

export const alertCheckKey = ({ projectId, cadence, check }: AlertCheckId): string =>
  `${projectId}|${cadence}|${check}`;

/** The day after the last one it asks something on. */
const endOf = ({ cadence, check }: Pick<AlertCheckId, 'cadence' | 'check'>): string =>
  addDays(check, cadence === 'weekly' ? 7 : 1);

// What is due -----------------------------------------------------------------------------------------

/** Weeks and days back that a check may still be judged; an older one is left out for good. */
const WEEKS_BACK = 1;
const DAYS_BACK = 3;

/** A check waits this long for answers the model has still to read, and is then judged without them. */
export const ALERT_READ_HOURS = 48;

/**
 * The checks the rules can run over (F7-01): not judged yet, all of its answers in and read, its numbers
 * worked out, and no question whose turn is still to come this week, as one that shares its answers with
 * another project may have (F2-07). A project's checks are judged in their order, so one that is not
 * ready holds up the next until it is too old. `skip` leaves out what the caller is resting from.
 */
export async function alertChecksDue(
  db: Db,
  now: Date,
  options: { readonly limit: number; readonly projectId?: string; readonly skip?: readonly string[] },
): Promise<AlertCheckId[]> {
  const today = iso(now).slice(0, 10);
  const back = (days: number): number[] => Array.from({ length: days + 1 }, (_, index) => days - index);
  const periods = [
    ...back(WEEKS_BACK).map((weeks) => ({
      cadence: 'weekly',
      starts: addWeeks(weekKey(now), -weeks),
      ends: addWeeks(weekKey(now), 1 - weeks),
    })),
    ...back(DAYS_BACK).map((days) => ({
      cadence: 'daily',
      starts: addDays(today, -days),
      ends: addDays(today, 1 - days),
    })),
  ];
  const rows = await db<{ project_id: string; workspace_id: string; cadence: AlertCadence; day: string }[]>`
    with periods as (
      select x.cadence::public.alert_cadence as cadence, x.starts, x.starts::timestamp at time zone 'UTC' as from_at,
             x.ends::timestamp at time zone 'UTC' as to_at
      from jsonb_to_recordset(${json(db, periods)}) as x(cadence text, starts date, ends date)
    ),
    tracked as materialized (
      select p.id, p.workspace_id
      from public.projects p join public.workspaces w on w.id = p.workspace_id
      where p.kind = 'tracking' and w.status = 'active' and ${isTracked(db)}
        ${options.projectId === undefined ? db`` : db`and p.id = ${options.projectId}`}
    ),
    waiting as materialized (
      select t.id as project_id, t.workspace_id, x.*
      from tracked t cross join periods x
      where not exists (select 1 from public.alert_checks a
                        where a.project_id = t.id and a.cadence = x.cadence and a.checked_on = x.starts)
    ),
    next as (
      select distinct on (w.project_id, w.cadence) w.*, c.still_open, c.last_in
      from waiting w
      cross join lateral (
        select bool_or(c.status = 'open') as still_open, max(c.closed_at) as last_in
        from public.checks c join public.prompts q on q.id = c.prompt_version_id
        where c.project_id = w.project_id and c.scheduled_for >= w.from_at and c.scheduled_for < w.to_at
          and q.schedule::text = w.cadence::text
        having count(*) > 0
      ) c
      order by w.project_id, w.cadence, w.starts
    )
    select n.project_id, n.workspace_id, n.cadence, n.starts::text as day
    from next n
    where not n.still_open
      and (n.project_id || '|' || n.cadence || '|' || n.starts) <> all(${db.array([...(options.skip ?? [])])}::text[])
      -- Its numbers: none asked for and not worked out yet, and the last ones went well.
      and not exists (
        select 1 from public.metric_requests r
        where r.project_id = n.project_id and r.week = date_trunc('week', n.starts)::date and r.finished_at is null)
      and (select r.error is null from public.metric_requests r
           where r.project_id = n.project_id and r.week = date_trunc('week', n.starts)::date
           order by r.id desc limit 1)
      -- Its answers: each read, and none about to be read again.
      and (n.last_in <= ${iso(new Date(now.getTime() - ALERT_READ_HOURS * HOUR_MS))}::timestamptz or (
        not exists (select 1 from public.extraction_recomputes x
                    where x.project_id = n.project_id and x.finished_at is null)
        and not exists (
          select 1
          from public.checks c
          join public.prompts q on q.id = c.prompt_version_id
          join public.answer_links l on l.check_id = c.id
          join public.answers a on a.id = l.answer_id
          left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
          where c.project_id = n.project_id and c.scheduled_for >= n.from_at and c.scheduled_for < n.to_at
            and q.schedule::text = n.cadence::text and a.status = 'ok'
            and (e.id is null or e.status = 'pending_llm' or e.llm_queued))))
      -- Its questions: every one that was there before the week began has been asked. A day's are all
      -- asked in the same hour.
      and (n.cadence = 'daily' or n.to_at <= ${iso(now)}::timestamptz or not exists (
        select 1
        from public.prompts q
        cross join lateral (
          with recursive versions as (
            select q.id, q.supersedes_id, q.created_at
            union all
            select o.id, o.supersedes_id, o.created_at
            from versions v join public.prompts o on o.id = v.supersedes_id
          )
          select bool_or(v.created_at < n.from_at) as known,
                 bool_or(exists (select 1 from public.checks c
                                 where c.prompt_version_id = v.id
                                   and c.scheduled_for >= n.from_at and c.scheduled_for < n.to_at)) as asked
          from versions v
        ) v
        where q.project_id = n.project_id and q.schedule = 'weekly' and q.status = 'active'
          and q.superseded_at is null and v.known and not v.asked))
    order by n.last_in, n.project_id, n.cadence
    limit ${options.limit}`;
  return rows.map((row) => ({
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    cadence: row.cadence,
    check: row.day,
  }));
}

// What it is held against -----------------------------------------------------------------------------

/** Everything about a project that the rules go by and that somebody can change at any moment. */
export interface WatchedProject {
  readonly project: { readonly id: string; readonly name: string };
  /** Null while the project has no client brand: there is nothing to judge then. */
  readonly client: { readonly id: string; readonly name: string } | null;
  readonly rivals: readonly { readonly id: string; readonly name: string }[];
  /** Every tracked brand with its aliases: the client, its rivals and their products. */
  readonly brands: readonly {
    readonly id: string;
    readonly name: string;
    readonly aliases: readonly string[];
  }[];
  /** The names somebody ignored, here or everywhere. */
  readonly ignored: readonly string[];
  /** The facts sheet: what was entered, and what was read from the website and confirmed. */
  readonly sheet: readonly { readonly id: string; readonly field: FactField; readonly value: string }[];
  readonly rules: Readonly<Record<SwitchedRule, boolean>>;
}

/** Null for a project that nobody watches: an audit's hidden one, or one that is gone. */
export async function watchedProject(db: Db, projectId: string): Promise<WatchedProject | null> {
  const [row] = await db<
    {
      id: string;
      name: string;
      sov_drop: boolean;
      new_rival: boolean;
      wrong_fact: boolean;
      brands: { id: string; name: string; role: 'client' | 'rival'; product: boolean; aliases: string[] }[];
      ignored: string[];
      sheet: { id: string; field: FactField; value: string }[];
    }[]
  >`
    select p.id, p.brand_name as name, s.sov_drop, s.new_rival, s.wrong_fact,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', b.id, 'name', b.name, 'role', b.role, 'product', b.parent_brand_id is not null,
          'aliases', coalesce((select jsonb_agg(a.alias order by a.alias, a.id)
                               from public.brand_aliases a where a.brand_id = b.id), '[]')) order by b.name, b.id)
        from public.brands b where b.project_id = p.id), '[]') as brands,
      coalesce((
        select jsonb_agg(i.name order by i.name)
        from (select n.name from public.ignored_names n where n.project_id = p.id
              union select g.name from public.global_ignored_names g) i), '[]') as ignored,
      coalesce((
        select jsonb_agg(jsonb_build_object('id', f.id, 'field', f.field, 'value', f.value)
                         order by f.field, f.value, f.id)
        from public.facts f
        where f.project_id = p.id and (f.source = 'user' or f.confirmed_at is not null)), '[]') as sheet
    from public.projects p
    join public.alert_settings s on s.project_id = p.id
    where p.id = ${projectId}`;
  if (!row) return null;
  const named = ({ id, name }: { id: string; name: string }) => ({ id, name });
  const client = row.brands.find((brand) => brand.role === 'client' && !brand.product);
  return {
    project: { id: row.id, name: row.name },
    client: client ? named(client) : null,
    rivals: row.brands.filter((brand) => brand.role === 'rival' && !brand.product).map(named),
    brands: row.brands.map(({ id, name, aliases }) => ({ id, name, aliases })),
    ignored: row.ignored,
    sheet: row.sheet,
    rules: { sov_drop: row.sov_drop, new_rival: row.new_rival, wrong_fact: row.wrong_fact },
  };
}

// The check itself -------------------------------------------------------------------------------------

/** One question's share of voice in one check: `SovReading` in `@cq/alerts`. */
export interface AlertReading {
  readonly prompt_id: string;
  readonly on: string;
  readonly engine: Engine | null;
  readonly mentions: number;
  readonly of: number;
  readonly valid: number;
  readonly requested: number;
  readonly partial: boolean;
}

/** What one valid answer says against the facts sheet; the ones that say nothing count as answers too. */
export interface AlertClaims {
  readonly prompt_id: string;
  readonly engine: Engine;
  readonly run: number;
  readonly claims: readonly StoredClaim[];
  readonly check_id: string;
}

export interface AlertCheckInput {
  readonly watched: WatchedProject;
  /** The last day it asked something on. */
  readonly on: string;
  /** Whether the project has questions of the other kind too. */
  readonly both: boolean;
  /** Whether one of its questions came in partial: some of the answers never came back (F2-20). */
  readonly partial: boolean;
  readonly noise: NoiseParams;
  /** This kind of question's shares, from as far back as the rule looks. */
  readonly readings: readonly AlertReading[];
  /** The week's rows that say what the engines and the new names did, and those of the weeks before. */
  readonly weekRows: readonly MetricRow[];
  /** The weeks, this one among them, whose rows read a check that came in partial. */
  readonly partialWeeks: readonly string[];
  readonly claims: readonly AlertClaims[];
}

/** A check's questions, each with its last check of the period that is closed. */
const askedIn = (db: Db, id: AlertCheckId) => db`
  select distinct on (c.prompt_version_id) c.id, c.prompt_version_id, c.scheduled_for, c.is_branded, c.status
  from public.checks c join public.prompts q on q.id = c.prompt_version_id
  where c.project_id = ${id.projectId} and c.status <> 'open' and q.schedule::text = ${id.cadence}
    and c.scheduled_for >= ${startOf(id.check)}::timestamptz
    and c.scheduled_for < ${startOf(endOf(id))}::timestamptz
  order by c.prompt_version_id, c.scheduled_for desc`;

/** Everything the rules read about one check, as of one moment; null when there is nothing to judge. */
export async function alertCheckInput(db: Db, id: AlertCheckId): Promise<AlertCheckInput | null> {
  return atOneMoment(db, async (tx) => {
    const watched = await watchedProject(tx, id.projectId);
    if (!watched?.client) return null;
    const [asked] = await tx<{ on: string | null; partial: boolean; both: boolean }[]>`
      with asked as (${askedIn(tx, id)})
      select (select to_char(max(a.scheduled_for) at time zone 'UTC', 'YYYY-MM-DD') from asked a) as "on",
             exists (select 1 from asked a where a.status = 'partial') as partial,
             exists (select 1 from public.prompts q
                     where q.project_id = ${id.projectId} and q.status = 'active' and q.superseded_at is null
                       and q.schedule::text <> ${id.cadence}) as both`;
    if (!asked?.on) return null;
    return {
      watched,
      on: asked.on,
      both: asked.both,
      partial: asked.partial,
      noise: await currentNoiseParams(tx),
      readings: await readingsOf(tx, id, watched.client.id),
      weekRows: await weekRowsOf(tx, id, watched.client.id),
      partialWeeks: await partialWeeksOf(tx, id),
      // Nothing is held against a sheet nobody asked to be watched.
      claims: watched.rules.wrong_fact ? await claimsOf(tx, id) : [],
    };
  });
}

/** Packed by question and engine: eight weeks of daily questions are thousands of numbers. */
async function readingsOf(db: Db, id: AlertCheckId, clientId: string): Promise<AlertReading[]> {
  const rows = await db<
    {
      prompt_id: string;
      engine: Engine | null;
      read: [on: string, mentions: number, of: number, valid: number, requested: number, partial: boolean][];
    }[]
  >`
    select m.prompt_version_id as prompt_id, m.engine,
           jsonb_agg(jsonb_build_array(m.checked_on, coalesce(m.numerator, 0), coalesce(m.denominator, 0), m.n_valid,
                                       m.n_requested, c.status = 'partial') order by m.checked_on) as read
    from public.metric_values m
    join public.prompts q on q.id = m.prompt_version_id
    join public.checks c on c.id = m.check_id
    where m.project_id = ${id.projectId} and m.grain = 'prompt' and m.metric = 'share_of_voice'
      and m.brand_id = ${clientId} and not m.branded and q.schedule::text = ${id.cadence}
      -- The days of a week's check lie up to 6 days before its last.
      and m.week >= ${weekKey(new Date(startOf(addDays(id.check, -SOV_LOOK_BACK_DAYS - 6))))}::date
      and m.checked_on < ${endOf(id)}::date
    group by m.prompt_version_id, m.engine`;
  return rows.flatMap(({ prompt_id, engine, read }) =>
    read.map(([on, mentions, of, valid, requested, partial]) => ({
      prompt_id,
      on,
      engine,
      mentions,
      of,
      valid,
      requested,
      partial,
    })),
  );
}

/** Weeks before in which an engine's label is looked up. */
const WEEKS_BEFORE = 4;
/** And new names: the 4 weeks they must have stayed rare (F7-03), and up to 4 partial ones after those. */
const NAME_WEEKS_BEFORE = 8;

async function weekRowsOf(db: Db, id: AlertCheckId, clientId: string): Promise<MetricRow[]> {
  const week = weekKey(new Date(startOf(id.check)));
  const rows = await db<{ row: StoredMetricValue }[]>`
    select to_jsonb(m) as row
    from public.metric_values m
    where m.project_id = ${id.projectId} and m.grain = 'week' and not m.branded
      and m.intent is null and m.language is null
      and m.week >= ${addWeeks(week, -NAME_WEEKS_BEFORE)}::date and m.week <= ${week}::date
      and (m.metric = 'new_brands'
        or (m.week >= ${addWeeks(week, -WEEKS_BEFORE)}::date
          and (m.metric = 'brands_moved'
            or (m.metric = 'coverage' and m.engine is not null and m.model_label is null)
            or (m.metric = 'mention_rate' and m.model_label is not null and m.brand_id = ${clientId}))))
    order by m.week, m.id`;
  return rows.map(({ row }) => metricRowOf(row));
}

/**
 * The weeks whose headline numbers read a partial check, as far back as new names are read. A week reads
 * every check of a weekly question and the last 3 of a daily one, as `rollupChecks` picks them.
 */
async function partialWeeksOf(db: Db, id: AlertCheckId): Promise<string[]> {
  const week = weekKey(new Date(startOf(id.check)));
  const rows = await db<{ week: string }[]>`
    with closed as (
      select date_trunc('week', c.scheduled_for at time zone 'UTC') as week, c.status, c.is_branded, q.schedule,
             row_number() over (partition by c.prompt_version_id, date_trunc('week', c.scheduled_for at time zone 'UTC')
                                order by c.scheduled_for desc, c.id desc) as from_last
      from public.checks c join public.prompts q on q.id = c.prompt_version_id
      where c.project_id = ${id.projectId} and c.status <> 'open'
        and c.scheduled_for >= ${startOf(addWeeks(week, -NAME_WEEKS_BEFORE))}::timestamptz
        and c.scheduled_for < ${startOf(addWeeks(week, 1))}::timestamptz
    )
    select distinct to_char(c.week, 'YYYY-MM-DD') as week from closed c
    where c.status = 'partial' and not c.is_branded
      and (c.schedule <> 'daily' or c.from_last <= ${DAILY_READING_CHECKS})
    order by week`;
  return rows.map((row) => row.week);
}

/**
 * What the check's answers say against the facts sheet, but for a question whose check came in partial:
 * no alert comes from that one (F2-20). A daily question is asked once a day, so its last 3 whole checks
 * are read together, each as a run (S06-06), under the check of the day.
 */
async function claimsOf(db: Db, id: AlertCheckId): Promise<AlertClaims[]> {
  const rows = await db<{ prompt_id: string; engine: Engine; check_id: string; runs: StoredClaim[][] }[]>`
    with asked as (${askedIn(db, id)}),
    read as (
      select a.id as check_id, a.prompt_version_id, b.id as read_id, b.scheduled_for
      from asked a
      cross join lateral (
        select c.id, c.scheduled_for from public.checks c
        where c.prompt_version_id = a.prompt_version_id and c.status = 'complete'
          and c.scheduled_for <= a.scheduled_for and c.scheduled_for > a.scheduled_for - interval '7 days'
        order by c.scheduled_for desc
        limit ${id.cadence === 'daily' ? DAILY_READING_CHECKS : 1}
      ) b
      where a.status = 'complete'
    )
    select r.check_id, r.prompt_version_id as prompt_id, l.engine,
           jsonb_agg(coalesce((select jsonb_agg(x.claim) from jsonb_array_elements(e.claims) x(claim)
                               where x.claim -> 'contradicts' = 'true'), '[]')
                     order by r.scheduled_for, l.run_index) as runs
    from read r
    join public.answer_links l on l.check_id = r.read_id
    join public.answers w on w.id = l.answer_id and w.status = 'ok'
    -- One the model has not read says nothing either way.
    join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
      and e.status = 'complete'
    group by r.check_id, r.prompt_version_id, l.engine
    order by r.prompt_version_id, l.engine`;
  return rows.flatMap(({ runs, ...of }) => runs.map((claims, index) => ({ ...of, run: index + 1, claims })));
}

// What only some alerts need ----------------------------------------------------------------------------

/**
 * Which brands each question's answers named, now and before the drop (S14-07): in the check before, and
 * for daily questions before the first of the two drops in a row, which is 2 readings of 3 checks back.
 */
export async function alertCells(
  db: Db,
  id: AlertCheckId,
): Promise<{ readonly cells: StoredCell[]; readonly before: StoredCell[] }> {
  const between = id.cadence === 'daily' ? 2 * DAILY_READING_CHECKS - 1 : 0;
  const rows = await db<{ row: StoredMetricValue; before: boolean }[]>`
    with asked as (${askedIn(db, id)}),
    read as (
      select a.id, false as before from asked a where not a.is_branded
      union all
      select b.id, true
      from asked a
      cross join lateral (
        select c.id from public.checks c
        where c.prompt_version_id = a.prompt_version_id and c.status = 'complete' and c.scheduled_for < a.scheduled_for
          and c.scheduled_for > a.scheduled_for - ${`${SOV_LOOK_BACK_DAYS} days`}::interval
        order by c.scheduled_for desc
        limit 1 offset ${between}
      ) b
      where not a.is_branded
    )
    select to_jsonb(m) as row, r.before
    from read r join public.metric_values m on m.check_id = r.id
    where m.grain = 'prompt' and m.metric = 'cell'
    order by m.id`;
  const cellsOf = (before: boolean): StoredCell[] =>
    rows.filter((each) => each.before === before).flatMap(({ row }) => storedCellOf(metricRowOf(row)) ?? []);
  return { cells: cellsOf(false), before: cellsOf(true) };
}

/** For each new name one of the week's answers that name it, the latest: the evidence of its alert (F7-06). */
export async function answersNaming(
  db: Db,
  id: Pick<AlertCheckId, 'projectId' | 'check'>,
  names: readonly string[],
): Promise<Map<string, string>> {
  if (names.length === 0) return new Map();
  const week = weekKey(new Date(startOf(id.check)));
  const rows = await db<{ name: string; link_id: string }[]>`
    select n.name, l.link_id
    from unnest(${db.array([...names])}::text[]) as n(name)
    cross join lateral (
      select l.id as link_id
      from public.checks c
      join public.answer_links l on l.check_id = c.id
      join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
      where c.project_id = ${id.projectId} and c.status <> 'open' and not c.is_branded
        and c.scheduled_for >= ${startOf(week)}::timestamptz
        and c.scheduled_for < ${startOf(addWeeks(week, 1))}::timestamptz
        and e.new_brands @> jsonb_build_array(jsonb_build_object('name', n.name))
      order by c.scheduled_for desc, l.engine, l.run_index
      limit 1
    ) l`;
  return new Map(rows.map((row) => [row.name, row.link_id]));
}
