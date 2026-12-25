import {
  afterQuietHours,
  isTimeZone,
  workspaceTimeZone,
  type AlertChannel,
  type AlertClosing,
  type AlertRule,
  type AlertTelling,
  type Engine,
  type Market,
} from '@cq/core';
import { alertChecksDue, watchedProject, type AlertCheckId, type WatchedProject } from './alert-input';
import { atomic, iso, json, type Db } from './db';

/*
 * What the alert rules found, kept (step 14; F7-05, F7-06, F7-11): one row for each alert for as long as
 * it is the same one, and one for each place a message about it has yet to reach. What is said, and
 * whether it is said again, is decided by the caller with `@cq/alerts`. Workers and tools only, on the
 * service connection (S03-01).
 */

/** One rule's numbers, as `@cq/alerts` reads them back; every rule's say which check they are from. */
export type AlertFacts = Readonly<Record<string, unknown>> & { readonly on: string };

export interface FoundAlert {
  readonly rule: AlertRule;
  readonly key: string;
  readonly facts: AlertFacts;
}

/** An alert as it stands before a check's findings are added. */
export interface StoredAlert {
  readonly id: string;
  readonly rule: AlertRule;
  readonly key: string;
  readonly facts: unknown;
  readonly open: boolean;
  readonly told: { readonly on: string; readonly facts: unknown } | null;
  readonly quiet_checks: number;
}

/** What becomes of a check's findings: `Settlement` in `@cq/alerts`. */
export interface AlertDecision {
  readonly found: readonly { readonly finding: FoundAlert; readonly told: AlertTelling | null }[];
  readonly quiet: readonly { readonly key: string; readonly quiet_checks: number }[];
  readonly closed: readonly { readonly key: string; readonly reason: AlertClosing }[];
}

export interface AlertDecider {
  /**
   * Decides with the project's alerts as they stand: open, or seen within the last 7 days. While alerts
   * are not `live` nothing it finds is kept (S14-20).
   */
  readonly settle: (
    known: readonly StoredAlert[],
    state: { readonly live: boolean; readonly muted: boolean },
  ) => { readonly decision: AlertDecision; readonly outcome: unknown };
  /** The same for an engine's change, beside the workspace's last note about that engine. */
  readonly note: (
    found: FoundAlert,
    last: StoredAlert | null,
  ) => { readonly facts: AlertFacts; readonly told: AlertTelling | null };
}

/**
 * - `stored`: it is judged, and what it found is kept;
 * - `again`: something it was judged by has changed since, so it is judged afresh at the next look;
 * - `gone`: nobody watches the project any more.
 */
export type StoredCheck = 'stored' | 'again' | 'gone';

/**
 * Keeps what the rules found in one check, once, and files the messages about it. `seen` is the project
 * the rules were run against: a rival added or a rule turned off in the meantime must not be alerted on.
 */
export async function storeAlertCheck(
  db: Db,
  id: AlertCheckId,
  input: {
    readonly seen: WatchedProject;
    /** The last day the check asked something on. */
    readonly on: string;
    /** Whether this worker can open Slack tokens; without the key, everything goes by email. */
    readonly slack: boolean;
  },
  decide: AlertDecider,
  now: Date,
): Promise<StoredCheck> {
  return atomic(db, async (tx) => {
    // Whoever changes how the project is watched waits for this, or this for them.
    const settings = await lockedSettings(tx, id.projectId);
    const watched = settings && (await watchedProject(tx, id.projectId));
    if (!settings || !watched) return 'gone';
    if (JSON.stringify(watched) !== JSON.stringify(input.seen)) return 'again';
    const due = await alertChecksDue(tx, now, { limit: 2, projectId: id.projectId });
    if (!due.some((each) => each.cadence === id.cadence && each.check === id.check)) return 'again';

    const [flag] = await tx<{ live: boolean }[]>`select public.client_alerts_on() as live`;
    const live = flag?.live === true;
    const muted = isMuted(settings, now);
    const known = live ? await knownAlerts(tx, id.projectId, input.on) : [];
    const { decision, outcome } = decide.settle(known, { live, muted });
    await tx`
      insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, judged_at, outcome)
      values (${id.projectId}, ${id.workspaceId}, ${id.cadence}, ${id.check}, ${iso(now)}, ${json(tx, outcome)})`;
    if (!live) return 'stored';

    const places = muted ? [] : await placesOf(tx, settings, input.slack, now);
    const told = await keepAlerts(tx, id, decision, known, now);
    await fileNotices(tx, id.workspaceId, told, places, now);
    for (const { finding } of decision.found) {
      if (finding.rule === 'engine_changed') await keepNote(tx, id, finding, decide.note, places, now);
    }
    return 'stored';
  });
}

/** Notes that a check says nothing: its project has no client brand yet. */
export async function passOverAlertCheck(
  db: Db,
  id: AlertCheckId,
  outcome: unknown,
  now: Date,
): Promise<void> {
  await db`
    insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, judged_at, outcome)
    select p.id, p.workspace_id, ${id.cadence}, ${id.check}, ${iso(now)}, ${json(db, outcome)}
    from public.projects p where p.id = ${id.projectId}
    on conflict do nothing`;
}

/**
 * Files these alerts for a project as if a check had just found them, in place of every one it had: for the
 * founders' own try of the messages (`pnpm alerts:smoke`, S14-42), never for a customer's project. Whether
 * the running worker can open the workspace's Slack token is for it to find out.
 */
export async function fileSampleAlerts(
  db: Db,
  project: { readonly projectId: string; readonly workspaceId: string },
  found: readonly FoundAlert[],
  now: Date,
): Promise<void> {
  await atomic(db, async (tx) => {
    const settings = await lockedSettings(tx, project.projectId);
    if (!settings) throw new Error('nobody watches this project');
    const places = isMuted(settings, now) ? [] : await placesOf(tx, settings, true, now);
    await tx`delete from public.alerts a where a.project_id = ${project.projectId}`;
    const told = await keepAlerts(
      tx,
      project,
      { found: found.map((finding) => ({ finding, told: 'new' })), quiet: [], closed: [] },
      [],
      now,
    );
    await fileNotices(tx, project.workspaceId, told, places, now);
  });
}

/** A project's latest check says how its engines are for as long as the next weekly one takes. */
const LATEST_FOR_DAYS = 8;

/**
 * The engines that gave too few valid answers when a project was last checked, with those projects: read
 * from what `CheckOutcome` in `@cq/alerts` keeps of every check (F7-09).
 */
export async function enginesUnheard(
  db: Db,
  now: Date,
): Promise<{ readonly engine: Engine; readonly projects: readonly string[] }[]> {
  return db<{ engine: Engine; projects: string[] }[]>`
    select s.engine, jsonb_agg(distinct k.project_id order by k.project_id) as projects
    from (
      select distinct on (c.project_id, c.cadence) c.project_id, c.outcome
      from public.alert_checks c join public.projects p on p.id = c.project_id and p.status = 'active'
      where c.judged_at > ${iso(now)}::timestamptz - ${`${LATEST_FOR_DAYS} days`}::interval
      order by c.project_id, c.cadence, c.checked_on desc
    ) k
    cross join lateral jsonb_to_recordset(k.outcome -> 'series') as s(engine text, outcome text)
    where s.engine is not null and s.outcome = 'low_coverage'
    group by s.engine
    order by s.engine`;
}

// The alerts ------------------------------------------------------------------------------------------

/** Days an alert counts as the same one after it was last seen (F7-05). */
const SAME_FOR_DAYS = 7;

async function knownAlerts(tx: Db, projectId: string, on: string): Promise<StoredAlert[]> {
  const rows = await tx<AlertRow[]>`
    select a.id, a.rule, a.key, a.facts, a.closed_at is null as open, a.told_on::text as told_on, a.told_facts,
           a.quiet_checks
    from public.alerts a
    where a.project_id = ${projectId} and (a.closed_at is null or a.seen_on >= ${on}::date - ${SAME_FOR_DAYS}::int)
    order by a.closed_at is null desc, a.seen_on desc, a.opened_at desc, a.id
    -- What somebody closes at this moment is seen as closed.
    for update`;
  const latest = new Map<string, StoredAlert>();
  for (const row of rows) if (!latest.has(row.key)) latest.set(row.key, storedAlert(row));
  return [...latest.values()];
}

interface AlertRow {
  readonly id: string;
  readonly rule: AlertRule;
  readonly key: string;
  readonly facts: unknown;
  readonly open: boolean;
  readonly told_on: string | null;
  readonly told_facts: unknown;
  readonly quiet_checks: number;
}

const storedAlert = ({ told_on, told_facts, ...row }: AlertRow): StoredAlert => ({
  ...row,
  told: told_on === null ? null : { on: told_on, facts: told_facts },
});

export interface ToldAlert {
  readonly alertId: string;
  readonly on: string;
  readonly told: AlertTelling;
}

/**
 * Writes a project's alerts. One that is found again after it was closed is the same alert, opened again,
 * so that its 7 days go on; unless it is told as new, which begins another. Returns what is to be told.
 */
async function keepAlerts(
  tx: Db,
  id: Pick<AlertCheckId, 'projectId' | 'workspaceId'>,
  decision: AlertDecision,
  known: readonly StoredAlert[],
  now: Date,
): Promise<ToldAlert[]> {
  const byKey = new Map(known.map((alert) => [alert.key, alert]));
  const reasons = new Map<AlertClosing, string[]>();
  for (const { key, reason } of decision.closed) {
    const alert = byKey.get(key);
    if (alert) reasons.set(reason, [...(reasons.get(reason) ?? []), alert.id]);
  }
  for (const [reason, ids] of reasons)
    await tx`select private.close_alerts(${tx.array(ids)}::uuid[], ${reason}::public.alert_closing)`;
  for (const { key, quiet_checks } of decision.quiet)
    await tx`update public.alerts a set quiet_checks = ${quiet_checks} where a.id = ${byKey.get(key)?.id ?? null}`;

  const told: ToldAlert[] = [];
  for (const each of decision.found) {
    const { rule, key, facts } = each.finding;
    if (rule === 'engine_changed') continue;
    const alert = byKey.get(key);
    let alertId = alert && (alert.open || each.told !== 'new') ? alert.id : null;
    if (alertId !== null) {
      await tx`
        update public.alerts a
        set facts = ${json(tx, facts)}, seen_on = ${facts.on}, quiet_checks = 0,
          opened_at = case when a.closed_at is null then a.opened_at else ${iso(now)}::timestamptz end,
          closed_at = null, closing = null, closed_by = null
        where a.id = ${alertId}`;
    } else {
      const [added] = await tx<{ id: string }[]>`
        insert into public.alerts (workspace_id, project_id, rule, key, facts, opened_at, seen_on)
        values (${id.workspaceId}, ${id.projectId}, ${rule}, ${key}, ${json(tx, facts)}, ${iso(now)}, ${facts.on})
        returning id`;
      alertId = added!.id;
    }
    if (each.told) told.push({ alertId, on: facts.on, told: each.told });
  }
  return told;
}

/**
 * An engine's note is the workspace's: its projects are checked one after another, and the first writes
 * it. The others' names are added, and only a place that has not had it is told (F7-09).
 */
async function keepNote(
  tx: Db,
  id: AlertCheckId,
  finding: FoundAlert,
  decide: AlertDecider['note'],
  places: readonly Place[],
  now: Date,
): Promise<void> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`alert_notes:${id.workspaceId}`}, 0))`;
  const [row] = await tx<AlertRow[]>`
    select a.id, a.rule, a.key, a.facts, false as open, a.told_on::text as told_on, a.told_facts, a.quiet_checks
    from public.alerts a
    where a.workspace_id = ${id.workspaceId} and a.project_id is null and a.key = ${finding.key}
    order by a.seen_on desc, a.opened_at desc, a.id
    limit 1`;
  const { facts, told } = decide(finding, row ? storedAlert(row) : null);
  let alertId = row?.id;
  if (alertId === undefined || told !== null) {
    const [added] = await tx<{ id: string }[]>`
      insert into public.alerts (workspace_id, project_id, rule, key, facts, opened_at, seen_on, closed_at, closing)
      values (${id.workspaceId}, null, ${finding.rule}, ${finding.key}, ${json(tx, facts)}, ${iso(now)}, ${facts.on},
              ${iso(now)}, 'note')
      returning id`;
    alertId = added!.id;
  } else {
    await tx`update public.alerts a set facts = ${json(tx, facts)} where a.id = ${alertId}`;
  }
  const reached = await tx<{ place: string }[]>`
    select coalesce(n.user_id::text, n.slack_channel_id) as place
    from public.alert_notices n where n.alert_id = ${alertId} and n.state <> 'cancelled'`;
  const known = new Set(reached.map(({ place }) => place));
  const others = places.filter((place) => !known.has(place.userId ?? place.channelId));
  await fileNotices(tx, id.workspaceId, [{ alertId, on: facts.on, told: 'new' }], others, now);
}

// Where they go ----------------------------------------------------------------------------------------

/** How a project is watched, as its alerts are being filed. */
export interface AlertSettingsNow {
  readonly project_id: string;
  readonly workspace_id: string;
  readonly quiet_from: number | null;
  readonly slack_channel_id: string | null;
  readonly slack_channel_name: string | null;
  readonly slack_failure: string | null;
  readonly muted_until: Date | null;
  readonly market: Market;
  readonly billing_country: string | null;
  /** Null when Slack was never connected. */
  readonly slack_connected: boolean | null;
  readonly slack_lost: string | null;
}

/** The settings of these projects, with what else says where and when their alerts may go. */
export const settingsOf = (db: Db, projects: readonly string[]) => db<AlertSettingsNow[]>`
  select s.project_id, s.workspace_id, s.quiet_from, s.slack_channel_id, s.slack_channel_name, s.slack_failure,
         s.muted_until, p.market, w.billing_country, c.token_box is not null as slack_connected,
         c.lost_reason as slack_lost
  from public.alert_settings s
  join public.projects p on p.id = s.project_id
  join public.workspaces w on w.id = s.workspace_id
  left join public.slack_connections c on c.workspace_id = s.workspace_id
  where s.project_id = any(${db.array([...projects])}::uuid[])`;

async function lockedSettings(tx: Db, projectId: string): Promise<AlertSettingsNow | null> {
  const [row] = await tx<AlertSettingsNow[]>`${settingsOf(tx, [projectId])} for update of s`;
  return row ?? null;
}

const isMuted = ({ muted_until }: AlertSettingsNow, now: Date): boolean =>
  muted_until !== null && muted_until > now;

/** Somebody's inbox or a Slack channel, and when a message may land there. */
export type Place = {
  readonly dueAt: Date;
  /** Why an email comes in place of a Slack message, in Slack's own word or one of ours. */
  readonly slackFailure: string | null;
} & (
  | { readonly channel: 'email'; readonly userId: string; readonly channelId?: undefined }
  | {
      readonly channel: 'slack';
      readonly userId?: undefined;
      readonly channelId: string;
      readonly channelName: string;
    }
);

/** Why nothing can be posted in a project's channel; null when it can, and when it has none. */
const slackFailureOf = (settings: AlertSettingsNow, canPost: boolean): string | null => {
  if (settings.slack_channel_id === null) return null;
  if (settings.slack_connected !== true) return settings.slack_lost ?? 'not_connected';
  return settings.slack_failure ?? (canPost ? null : 'token_unreadable');
};

const clockOf = (settings: AlertSettingsNow): string =>
  workspaceTimeZone(settings.billing_country, settings.market);

/** Everywhere a project's alerts go now: its Slack channel, and the people on its list. */
async function placesOf(tx: Db, settings: AlertSettingsNow, canPost: boolean, now: Date): Promise<Place[]> {
  const failure = slackFailureOf(settings, canPost);
  const channel = failure === null ? settings.slack_channel_id : null;
  return [
    ...(channel === null
      ? []
      : [
          {
            channel: 'slack' as const,
            channelId: channel,
            channelName: settings.slack_channel_name ?? channel,
            slackFailure: null,
            dueAt: afterQuietHours(now, settings.quiet_from, clockOf(settings)),
          },
        ]),
    ...(await inboxesOf(tx, settings, failure, now)),
  ];
}

/**
 * The people a project's alerts are emailed to: its list, or, when Slack fails and the list is empty, the
 * Owner and the Admins, so that no alert is lost (section 4.4).
 */
export async function inboxesOf(
  tx: Db,
  settings: AlertSettingsNow,
  failure: string | null,
  now: Date,
): Promise<Extract<Place, { readonly channel: 'email' }>[]> {
  const rows = await tx<{ user_id: string; time_zone: string | null; listed: boolean }[]>`
    select m.user_id, m.time_zone, r.user_id is not null as listed
    from public.members m
    left join public.alert_recipients r on r.project_id = ${settings.project_id} and r.user_id = m.user_id
    where m.workspace_id = ${settings.workspace_id} and m.status = 'active'
      and (r.user_id is not null or m.role in ('owner', 'admin'))
    order by m.user_id`;
  const listed = rows.filter((row) => row.listed);
  return (listed.length > 0 || failure === null ? listed : rows).map((row) => ({
    channel: 'email',
    userId: row.user_id,
    slackFailure: failure,
    dueAt: afterQuietHours(
      now,
      settings.quiet_from,
      row.time_zone !== null && isTimeZone(row.time_zone) ? row.time_zone : clockOf(settings),
    ),
  }));
}

/**
 * Files a message for each alert and place. One that still waits for the same place takes the latest
 * telling and keeps its turn, and stays "new" when nobody there has heard of the alert yet.
 */
export async function fileNotices(
  tx: Db,
  workspaceId: string,
  alerts: readonly ToldAlert[],
  places: readonly Place[],
  now: Date,
): Promise<void> {
  const rowsFor = (channel: AlertChannel) =>
    alerts.flatMap(({ alertId, on, told }) =>
      places
        .filter((place) => place.channel === channel)
        .map((place) => ({
          workspace_id: workspaceId,
          alert_id: alertId,
          told_on: on,
          told,
          channel,
          user_id: place.userId ?? null,
          slack_channel_id: place.channelId ?? null,
          slack_channel_name: place.channel === 'slack' ? place.channelName : null,
          slack_failure: place.slackFailure,
          due_at: iso(place.dueAt),
          created_at: iso(now),
        })),
    );
  const insert = (channel: AlertChannel) => tx`
    insert into public.alert_notices as n (workspace_id, alert_id, told_on, told, channel, user_id, slack_channel_id,
                                           slack_channel_name, slack_failure, due_at, created_at)
    select x.workspace_id, x.alert_id, x.told_on, x.told, x.channel, x.user_id, x.slack_channel_id,
           x.slack_channel_name, x.slack_failure, x.due_at, x.created_at
    from jsonb_populate_recordset(null::public.alert_notices, ${json(tx, rowsFor(channel))}) x`;
  // One on its way at this moment is left alone: the next check says what became of the alert.
  const instead = tx`
    do update set told_on = excluded.told_on, slack_failure = excluded.slack_failure,
      told = case when n.told = 'new' then n.told else excluded.told end
    where n.claimed_at is null`;
  if (rowsFor('email').length > 0)
    await tx`${insert('email')} on conflict (alert_id, user_id) where state = 'due' and channel = 'email' ${instead}`;
  if (rowsFor('slack').length > 0)
    await tx`${insert('slack')} on conflict (alert_id, slack_channel_id) where state = 'due' and channel = 'slack' ${instead}`;
}
