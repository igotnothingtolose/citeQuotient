import type { AlertChannel, AlertRule, AlertTelling } from '@cq/core';
import { fileNotices, inboxesOf, settingsOf, type AlertFacts } from './alerts';
import { atomic, HOUR_MS, iso, json, MINUTE_MS, type Db } from './db';
import { isTracked } from './sources';

/*
 * The messages of the alerts on their way (step 14; F7-05, F7-06): what is due for one place goes in one
 * message, what Slack does not take goes by email instead, and a Slack that has let our app go is told of
 * once (section 4.7). Workers and tools only, on the service connection (S03-01).
 */

/** A message taken up this long ago and heard of no more was cut off by a restart: it is due again. */
export const ALERT_STALE_MS = 2 * MINUTE_MS;

/** How long a message waits, at most, for the other checks under way when it was filed (S14-24). */
export const DIGEST_WAIT_HOURS = 3;

/** One message on its way, and the alerts it tells of. */
export interface AlertMessageToSend {
  /** What the mail service knows it by: tried again, it is the same message. */
  readonly id: string;
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    /** An agency calls its projects clients. */
    readonly agency: boolean;
  };
  /** Counted from 1. */
  readonly attempt: number;
  readonly dueAt: Date;
  readonly alerts: readonly {
    readonly id: string;
    /** Null for an engine's note. */
    readonly project: { readonly id: string; readonly name: string } | null;
    readonly rule: AlertRule;
    readonly key: string;
    readonly facts: AlertFacts;
    readonly told: AlertTelling;
  }[];
}

/** A message for one person's inbox. */
export interface AlertEmailToSend extends AlertMessageToSend {
  readonly to: {
    /** Null for somebody whose account is gone. */
    readonly email: string | null;
    /** On the list of each project it is about; otherwise the Owner or an Admin stands in for it. */
    readonly listed: boolean;
  };
  /** Why it comes in place of a Slack message; null when it does not. */
  readonly slackFailure: string | null;
}

/** A message for one channel of a workspace's Slack. */
export interface AlertPostToSend extends AlertMessageToSend {
  readonly to: {
    readonly channelId: string;
    /** The encrypted token; null when Slack has taken it back, or somebody disconnected it. */
    readonly tokenBox: string | null;
    /** Slack's word for why it took it back. */
    readonly lost: string | null;
  };
}

/** Calls off what has nobody or nothing left to go to: a paused project's, and somebody's who has left. */
export async function cancelStoppedAlerts(db: Db): Promise<number> {
  const rows = await db`
    update public.alert_notices n set state = 'cancelled'
    from public.alerts a
    join public.workspaces w on w.id = a.workspace_id
    left join public.projects p on p.id = a.project_id
    where a.id = n.alert_id and n.state = 'due' and n.claimed_at is null
      and (w.status <> 'active' or (p.id is not null and not ${isTracked(db)})
        or (n.channel = 'email' and not exists (
              select 1 from public.members m
              where m.workspace_id = n.workspace_id and m.user_id = n.user_id and m.status = 'active')))`;
  return rows.count;
}

/** Takes the next email (F7-05): everything due for one inbox of a workspace, under the id given here. */
export async function claimAlertEmail(
  db: Db,
  messageId: string,
  now: Date,
): Promise<AlertEmailToSend | null> {
  const rows = await claim(db, 'email', messageId, now);
  const [first] = rows;
  if (!first) return null;
  return {
    ...messageOf(first, rows),
    to: { email: first.email, listed: rows.every((row) => row.listed) },
    slackFailure: rows.find((row) => row.slack_failure !== null)?.slack_failure ?? null,
  };
}

/** Takes the next post in Slack (F7-06): everything due for one channel of a workspace. */
export async function claimAlertPost(db: Db, messageId: string, now: Date): Promise<AlertPostToSend | null> {
  const rows = await claim(db, 'slack', messageId, now);
  const [first] = rows;
  if (!first || first.slack_channel_id === null) return null;
  return {
    ...messageOf(first, rows),
    to: { channelId: first.slack_channel_id, tokenBox: first.token_box, lost: first.lost_reason },
  };
}

/** One alert of a message, with what the message needs to know of the place it goes to. */
interface ClaimedNotice {
  readonly id: string;
  readonly workspace_id: string;
  readonly workspace_name: string;
  readonly agency: boolean;
  readonly email: string | null;
  readonly slack_channel_id: string | null;
  readonly token_box: string | null;
  readonly lost_reason: string | null;
  readonly attempts: number;
  readonly due_at: Date;
  readonly slack_failure: string | null;
  readonly told: AlertTelling;
  readonly alert_id: string;
  readonly rule: AlertRule;
  readonly key: string;
  readonly facts: AlertFacts;
  readonly project_id: string | null;
  readonly project_name: string | null;
  readonly listed: boolean;
}

const messageOf = (first: ClaimedNotice, rows: readonly ClaimedNotice[]): AlertMessageToSend => ({
  id: first.id,
  workspace: { id: first.workspace_id, name: first.workspace_name, agency: first.agency },
  attempt: Math.max(...rows.map((row) => row.attempts)),
  dueAt: new Date(Math.min(...rows.map((row) => row.due_at.getTime()))),
  alerts: rows.map((row) => ({
    id: row.alert_id,
    project:
      row.project_id === null || row.project_name === null
        ? null
        : { id: row.project_id, name: row.project_name },
    rule: row.rule,
    key: row.key,
    facts: row.facts,
    told: row.told,
  })),
});

/**
 * Everything due for the next place of one kind. It waits for the workspace's other checks that were
 * under way when it was filed, so that one round of checks is one digest; a message that is tried again
 * stays as it was.
 */
async function claim(
  db: Db,
  channel: AlertChannel,
  messageId: string,
  now: Date,
): Promise<readonly ClaimedNotice[]> {
  const before = (ms: number): string => iso(new Date(now.getTime() - ms));
  return atomic(db, async (tx) => {
    // One at a time: two workers that each hold a part of one message would wait for one another.
    await tx`select pg_advisory_xact_lock(hashtextextended('alert_messages', 0))`;
    return tx<ClaimedNotice[]>`
    with next as (
      select n.workspace_id, n.channel, n.user_id, n.slack_channel_id, n.message_id
      from public.alert_notices n
      where n.state = 'due' and n.due_at <= ${iso(now)}::timestamptz
        and n.channel = ${channel}
        and (n.claimed_at is null or n.claimed_at <= ${before(ALERT_STALE_MS)}::timestamptz)
        and (n.message_id is not null or n.created_at <= ${before(DIGEST_WAIT_HOURS * HOUR_MS)}::timestamptz
          or not exists (
            select 1
            from public.projects p
            join public.checks c on c.project_id = p.id
            join public.prompts q on q.id = c.prompt_version_id
            where p.workspace_id = n.workspace_id and p.kind = 'tracking' and p.status = 'active'
              and c.scheduled_for <= n.created_at
              and c.scheduled_for > n.created_at - ${`${DIGEST_WAIT_HOURS} hours`}::interval
              and not exists (
                select 1 from public.alert_checks k
                where k.project_id = p.id and k.cadence::text = q.schedule::text
                  and k.checked_on = case when q.schedule = 'weekly'
                                       then date_trunc('week', c.scheduled_for at time zone 'UTC')
                                       else c.scheduled_for at time zone 'UTC' end::date)))
      order by n.due_at, n.created_at, n.id
      limit 1
      for update of n skip locked
    ),
    claimed as (
      update public.alert_notices n
      set claimed_at = ${iso(now)}, attempts = n.attempts + 1, message_id = coalesce(x.message_id, ${messageId})
      from next x
      where n.state = 'due' and n.workspace_id = x.workspace_id and n.channel = x.channel
        and (n.user_id = x.user_id or n.slack_channel_id = x.slack_channel_id)
        and case when x.message_id is null then n.message_id is null and n.due_at <= ${iso(now)}::timestamptz
                 else n.message_id = x.message_id end
      returning n.*
    )
    select c.message_id as id, c.workspace_id, w.name as workspace_name, w.type = 'agency' as agency, u.email,
           c.slack_channel_id, s.token_box, s.lost_reason, c.attempts, c.due_at, c.slack_failure, c.told,
           a.id as alert_id, a.rule, a.key, a.facts, p.id as project_id, p.brand_name as project_name,
           (p.id is null or r.user_id is not null) as listed
    from claimed c
    join public.alerts a on a.id = c.alert_id
    join public.workspaces w on w.id = c.workspace_id
    left join public.projects p on p.id = a.project_id
    left join auth.users u on u.id = c.user_id
    left join public.slack_connections s on s.workspace_id = c.workspace_id and c.channel = 'slack'
    left join public.alert_recipients r on r.project_id = a.project_id and r.user_id = c.user_id
    order by a.opened_at, a.id`;
  });
}

/**
 * Notes a message that went, and what was told with it: from now on its alerts count as told (S14-17). It
 * went even if one of them was called off in the same moment.
 */
export async function noteAlertsSent(
  db: Db,
  message: Pick<AlertMessageToSend, 'id' | 'alerts'>,
  providerId: string | null,
  now: Date,
): Promise<void> {
  const told = message.alerts.map(({ id, facts }) => ({ id, on: facts.on, facts }));
  await atomic(db, async (tx) => {
    await tx`
      update public.alert_notices n
      set state = 'sent', sent_at = ${iso(now)}, provider_id = ${providerId}, claimed_at = null
      where n.message_id = ${message.id} and n.state in ('due', 'cancelled')`;
    // Two places can be told of it days apart; the later figures are the ones to compare with.
    await tx`
      update public.alerts a set told_on = x."on", told_facts = x.facts
      from jsonb_to_recordset(${json(tx, told)}) as x(id uuid, "on" date, facts jsonb)
      where a.id = x.id and (a.told_on is null or a.told_on <= x."on")`;
  });
}

/** Puts a message that is on its way off until then: nothing was wrong with it. */
export async function postponeAlerts(db: Db, messageId: string, until: Date): Promise<void> {
  await db`
    update public.alert_notices n set claimed_at = ${iso(new Date(until.getTime() - ALERT_STALE_MS))}
    where n.message_id = ${messageId} and n.state = 'due'`;
}

/** Gives a message up, with why, as the Alerts page says it after "Not sent". */
export async function failAlerts(db: Db, messageId: string, failure: string): Promise<void> {
  await db`
    update public.alert_notices n set state = 'failed', failure = ${failure}, claimed_at = null
    where n.message_id = ${messageId} and n.state = 'due'`;
}

/** Gives up every email that has been due since then: there is no way to send one. */
export async function failDueAlertEmails(db: Db, failure: string, since: Date): Promise<number> {
  const rows = await db`
    update public.alert_notices n set state = 'failed', failure = ${failure}, claimed_at = null
    where n.state = 'due' and n.channel = 'email' and n.due_at <= ${iso(since)}::timestamptz`;
  return rows.count;
}

// Slack -------------------------------------------------------------------------------------------------

/** Why Slack does not take a message, in its own word or one of ours, and in words for the page. */
export interface SlackRefusal {
  readonly error: string;
  readonly words: string;
}

/** Sends one Slack message by email instead: what Slack said was about this message alone. */
export async function emailInstead(
  db: Db,
  messageId: string,
  refusal: SlackRefusal,
  now: Date,
): Promise<void> {
  await atomic(db, (tx) => moveToEmail(tx, tx`n.message_id = ${messageId}`, refusal, now));
}

/**
 * A channel that takes nothing from us: until somebody picks another, the alerts of its projects go by
 * email, and so does what still waits for it.
 */
export async function closeSlackChannel(
  db: Db,
  message: { readonly id: string; readonly workspaceId: string; readonly channelId: string },
  refusal: SlackRefusal,
  now: Date,
): Promise<void> {
  const { id, workspaceId, channelId } = message;
  await atomic(db, async (tx) => {
    await tx`
      update public.alert_settings s set slack_failure = ${refusal.error}, slack_failed_at = ${iso(now)}
      where s.workspace_id = ${workspaceId} and s.slack_channel_id = ${channelId}`;
    await moveToEmail(
      tx,
      tx`n.workspace_id = ${workspaceId} and n.slack_channel_id = ${channelId}
         and (n.claimed_at is null or n.message_id = ${id})`,
      refusal,
      now,
    );
  });
}

/**
 * Slack has taken our token back (section 4.7): it is forgotten, and what still waits goes by email.
 * False when the workspace has connected Slack afresh in the meantime, which nothing here undoes.
 */
export async function loseSlack(
  db: Db,
  connection: { readonly workspaceId: string; readonly tokenBox: string; readonly messageId?: string },
  refusal: SlackRefusal,
  now: Date,
): Promise<boolean> {
  const { workspaceId, tokenBox, messageId = null } = connection;
  return atomic(db, async (tx) => {
    const lost = await tx`
      update public.slack_connections c
      set token_box = null, lost_at = ${iso(now)}, lost_reason = ${refusal.error}, told_at = null
      where c.workspace_id = ${workspaceId} and c.token_box = ${tokenBox}`;
    if (lost.count === 0) return false;
    await moveToEmail(
      tx,
      tx`n.workspace_id = ${workspaceId} and (n.claimed_at is null or n.message_id = ${messageId}::uuid)`,
      refusal,
      now,
    );
    return true;
  });
}

/**
 * Gives up these Slack messages, and files each alert for the inboxes of its projects instead. Somebody
 * who was emailed about it anyway gets nothing twice.
 */
async function moveToEmail(tx: Db, which: ReturnType<Db>, refusal: SlackRefusal, now: Date): Promise<void> {
  const moved = await tx<
    {
      workspace_id: string;
      alert_id: string;
      told_on: string;
      told: AlertTelling;
      slack_channel_id: string;
      projects: string[];
    }[]
  >`
    with moved as (
      update public.alert_notices n set state = 'failed', failure = ${refusal.words}, claimed_at = null
      where ${which} and n.channel = 'slack' and n.state = 'due'
      returning n.workspace_id, n.alert_id, n.told_on, n.told, n.slack_channel_id
    )
    select m.workspace_id, m.alert_id, m.told_on::text as told_on, m.told, m.slack_channel_id,
           case when a.project_id is null
             then (select jsonb_agg(x.project -> 'id') from jsonb_array_elements(a.facts -> 'projects') x(project))
             else jsonb_build_array(a.project_id) end as projects
    from moved m join public.alerts a on a.id = m.alert_id
    order by m.alert_id, m.slack_channel_id`;
  for (const notice of moved) {
    const reached = await tx<{ user_id: string }[]>`
      select n.user_id from public.alert_notices n
      where n.alert_id = ${notice.alert_id} and n.channel = 'email' and n.state = 'sent'
        and n.told_on = ${notice.told_on}`;
    const told = new Set(reached.map((row) => row.user_id));
    // An engine's note is about every project it held alerts of, and the channel is that of some; of none any
    // more once the workspace has left that Slack.
    const watched = await settingsOf(tx, notice.projects);
    const posted = watched.filter((settings) => settings.slack_channel_id === notice.slack_channel_id);
    for (const settings of posted.length > 0 ? posted : watched) {
      const inboxes = (await inboxesOf(tx, settings, refusal.error, now)).filter(
        ({ userId }) => !told.has(userId),
      );
      await fileNotices(
        tx,
        notice.workspace_id,
        [{ alertId: notice.alert_id, on: notice.told_on, told: notice.told }],
        inboxes,
        now,
      );
      for (const { userId } of inboxes) told.add(userId);
    }
  }
}

/** The workspaces of ours that are connected to one Slack. */
export async function slackConnectionsTo(
  db: Db,
  teamId: string,
): Promise<{ readonly workspaceId: string; readonly tokenBox: string; readonly connectedAt: Date }[]> {
  const rows = await db<{ workspace_id: string; token_box: string; connected_at: Date }[]>`
    select c.workspace_id, c.token_box, c.connected_at
    from public.slack_connections c
    where c.team_id = ${teamId} and c.token_box is not null
    order by c.workspace_id`;
  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    tokenBox: row.token_box,
    connectedAt: row.connected_at,
  }));
}

/** A Slack that has let our app go, which its agency has not been told of yet. */
export interface LostSlack {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly teamName: string;
  /** Slack's word for why. */
  readonly reason: string;
  readonly lostAt: Date;
  /** The projects whose alerts went to a channel there. */
  readonly projects: readonly string[];
  /** The Owner and the Admins. */
  readonly tell: readonly { readonly userId: string; readonly email: string }[];
}

/** Takes the losses nobody was told of, marking them as told; one that cannot be sent is given back. */
export async function claimLostSlacks(db: Db, now: Date): Promise<LostSlack[]> {
  const rows = await db<
    {
      workspace_id: string;
      workspace_name: string;
      team_name: string;
      lost_reason: string;
      lost_at: Date;
      projects: string[];
      tell: { id: string; email: string }[];
    }[]
  >`
    with claimed as (
      update public.slack_connections c set told_at = ${iso(now)}
      where c.lost_at is not null and c.told_at is null
      returning c.workspace_id, c.team_name, c.lost_reason, c.lost_at
    )
    select c.*, w.name as workspace_name,
      coalesce((
        select jsonb_agg(p.brand_name order by p.brand_name, p.id)
        from public.alert_settings s join public.projects p on p.id = s.project_id
        where s.workspace_id = c.workspace_id and s.slack_channel_id is not null and p.status = 'active'), '[]')
        as projects,
      coalesce((
        select jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email) order by m.role, u.email)
        from public.members m join auth.users u on u.id = m.user_id
        where m.workspace_id = c.workspace_id and m.role in ('owner', 'admin') and m.status = 'active'), '[]') as tell
    from claimed c
    join public.workspaces w on w.id = c.workspace_id and w.status = 'active'
    order by c.workspace_id`;
  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    teamName: row.team_name,
    reason: row.lost_reason,
    lostAt: row.lost_at,
    projects: row.projects,
    tell: row.tell.map(({ id, email }) => ({ userId: id, email })),
  }));
}

/** Gives a loss back, so that a later look tells of it. */
export async function releaseLostSlack(
  db: Db,
  lost: Pick<LostSlack, 'workspaceId' | 'lostAt'>,
): Promise<void> {
  await db`
    update public.slack_connections c set told_at = null
    where c.workspace_id = ${lost.workspaceId} and c.lost_at = ${iso(lost.lostAt)}`;
}
