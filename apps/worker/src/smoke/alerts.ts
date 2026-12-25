import { randomUUID } from 'node:crypto';
import { alertSettingsPath } from '@cq/alerts';
import { SAMPLE_ALERTS, SAMPLE_CLIENT } from '@cq/alerts/sample';
import { plural } from '@cq/audit';
import { weekKey, type AlertChannel, type AlertNoticeState } from '@cq/core';
import { fileSampleAlerts, settingsOf, type Db, type FoundAlert } from '@cq/db/pipeline';
import { failureWords } from '@cq/slack';
import { asFounder, ownProject, watchUntil, type WatchOptions } from './smoke';

/*
 * `pnpm alerts:smoke` (step 14, testing instruction 2): F7's three sample alerts, filed for a client in a
 * workspace of a founder's own as if this week's check had found them, for the running worker to send. The
 * founders read them in Slack and by email beside section 5 of the step, and once more after they removed
 * our app from that Slack. The samples are what the rules make of the stored fixtures, which the tests of
 * `packages/alerts` hold them to (S14-42). The client has no questions, so nothing is asked of DataForSEO.
 */

export const ALERT_SMOKE_WORKSPACE = 'Alerts smoke';

const { sov_drop: DROP, new_rival: RIVAL, wrong_fact: FACT } = SAMPLE_ALERTS;

export interface AlertSmokeProject {
  readonly workspaceId: string;
  readonly projectId: string;
  /** The tracked rival that gained prompts. */
  readonly rivalId: string;
  /** The line of the facts sheet that an engine contradicts. */
  readonly factId: string;
}

/**
 * Finds the founder's workspace for this, or makes it: the samples' client, its rival and its facts sheet.
 * Those two are written afresh, so whatever closed an earlier sample can be tried on the next.
 */
export async function prepareAlertSmoke(db: Db, ownerId: string): Promise<AlertSmokeProject> {
  return asFounder(db, ownerId, async (tx) => {
    const { workspaceId, projectId } = await ownProject(tx, ownerId, {
      workspace: ALERT_SMOKE_WORKSPACE,
      project: SAMPLE_CLIENT,
    });
    await tx`delete from public.ignored_names where project_id = ${projectId}`;
    await tx`delete from public.brands where project_id = ${projectId}`;
    await tx`delete from public.facts where project_id = ${projectId}`;
    const [, rival] = await tx<{ id: string }[]>`
      insert into public.brands (workspace_id, project_id, name, role)
      values (${workspaceId}, ${projectId}, ${SAMPLE_CLIENT}, 'client'),
             (${workspaceId}, ${projectId}, ${DROP.facts.gained!.name}, 'rival')
      returning id`;
    const { field, value } = FACT.facts.sheet[0]!;
    const [fact] = await tx<{ id: string }[]>`
      insert into public.facts (workspace_id, project_id, field, value, confirmed_at)
      values (${workspaceId}, ${projectId}, ${field}, ${value}, now())
      returning id`;
    return { workspaceId, projectId, rivalId: rival!.id, factId: fact!.id };
  });
}

/** The samples as this week's check of that project would have found them. */
export function samplesFor({ rivalId, factId }: AlertSmokeProject, now: Date): FoundAlert[] {
  const check = { on: now.toISOString().slice(0, 10), week: weekKey(now) };
  return [
    { ...DROP, facts: { ...DROP.facts, ...check, gained: { ...DROP.facts.gained!, brand_id: rivalId } } },
    // No stored answer says any of it: "See an answer" is left out, and the others open an empty list.
    { ...RIVAL, facts: { ...RIVAL.facts, ...check, link_id: null } },
    {
      ...FACT,
      facts: {
        ...FACT.facts,
        ...check,
        check_id: randomUUID(),
        sheet: FACT.facts.sheet.map((line) => ({ ...line, id: factId })),
      },
    },
  ];
}

export const fileSamples = (db: Db, project: AlertSmokeProject, now: Date): Promise<void> =>
  fileSampleAlerts(db, project, samplesFor(project, now), now);

/** What went, or is to go, to one inbox or channel at once. */
export interface AlertSmokeMessage {
  readonly channel: AlertChannel;
  /** An email address, or the name of a Slack channel. */
  readonly to: string;
  readonly alerts: number;
  readonly state: AlertNoticeState;
  readonly dueAt: Date;
  readonly sentAt: Date | null;
  /** Why it was given up on. */
  readonly failure: string | null;
  /** Slack's word for why an email comes in its place. */
  readonly slackFailure: string | null;
}

export interface AlertSmokeStatus {
  readonly at: Date;
  readonly messages: readonly AlertSmokeMessage[];
  readonly mutedUntil: Date | null;
  /** Whether a Slack channel is picked for the client. */
  readonly slack: boolean;
}

export async function alertSmokeStatus(
  db: Db,
  { projectId }: Pick<AlertSmokeProject, 'projectId'>,
  now: Date,
): Promise<AlertSmokeStatus> {
  const [settings] = await settingsOf(db, [projectId]);
  const messages = await db<AlertSmokeMessage[]>`
    select n.channel, coalesce(u.email, n.slack_channel_name) as "to", count(*)::int as alerts, n.state,
           min(n.due_at) as "dueAt", max(n.sent_at) as "sentAt", min(n.failure) as failure,
           min(n.slack_failure) as "slackFailure"
    from public.alert_notices n
    join public.alerts a on a.id = n.alert_id
    left join auth.users u on u.id = n.user_id
    where a.project_id = ${projectId}
    group by n.channel, coalesce(u.email, n.slack_channel_name), n.state, n.message_id
    order by n.channel desc, "to", "dueAt"`;
  const mutedUntil = settings?.muted_until ?? null;
  return {
    at: now,
    messages: [...messages],
    mutedUntil: mutedUntil !== null && mutedUntil > now ? mutedUntil : null,
    slack: typeof settings?.slack_channel_id === 'string',
  };
}

/** Over when nothing is left that could go now: what quiet hours hold is for the morning. */
export const alertSmokeDone = ({ messages, at }: AlertSmokeStatus): boolean =>
  messages.every(({ state, dueAt }) => state !== 'due' || dueAt > at);

const utc = (at: Date): string => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const placeWords = ({ channel, to }: AlertSmokeMessage): string =>
  channel === 'slack' ? `Slack #${to}` : `Email to ${to}`;

function stateWords(message: AlertSmokeMessage, now: Date): string {
  const { state, dueAt, sentAt, failure, slackFailure } = message;
  const instead = slackFailure === null ? '' : ` in place of Slack (${failureWords(slackFailure)})`;
  switch (state) {
    case 'due':
      return dueAt > now ? `held by quiet hours until ${utc(dueAt)}${instead}` : `on its way${instead}`;
    case 'sent':
      return `sent at ${utc(sentAt ?? dueAt)}${instead}`;
    case 'failed':
      return `not sent: ${failure ?? 'no reason was kept'}`;
    case 'cancelled':
      return 'called off, by a mute, a closed alert or the switch in /admin';
  }
}

/** One line of progress, written whenever it changes. */
export const alertSmokeProgress = ({ messages, at }: AlertSmokeStatus): string =>
  messages.length === 0
    ? 'Nobody is told.'
    : messages.map((message) => `${placeWords(message)}: ${stateWords(message, at)}.`).join(' ');

/** The final report: what the founders set beside acceptance criteria 1, 4 and 5. */
export function alertSmokeReport(status: AlertSmokeStatus, project: AlertSmokeProject): string[] {
  const { messages, mutedUntil, slack, at } = status;
  const settings = alertSettingsPath(`/w/${project.workspaceId}`, project.projectId);
  const lines = messages.map(
    (message) =>
      `  ${placeWords(message)}: ${plural(message.alerts, 'alert')} in one message, ${stateWords(message, at)}.`,
  );
  if (mutedUntil !== null)
    lines.push(`  ${SAMPLE_CLIENT} is muted until ${utc(mutedUntil)}: they wait in its inbox.`);
  else if (messages.length === 0)
    lines.push('  Nobody is on its list and it has no Slack channel: they wait in its inbox.');
  if (!alertSmokeDone(status)) lines.push('Not everything has gone yet: is the worker running?');
  if (!slack)
    lines.push(
      `${SAMPLE_CLIENT} has no Slack channel yet. Open ${settings} in the web app, connect Slack, pick one, ` +
        'and run this again.',
    );
  if (messages.some(({ state, dueAt }) => state === 'due' && dueAt > at))
    lines.push(`To have them now, turn quiet hours off at ${settings} and run this again.`);
  if (messages.some(({ state }) => state === 'sent'))
    lines.push(
      'Read them beside section 5 of docs/roadmap/step-14-f7-alerts.md: the same numbers, and the same words. ' +
        'Their links open a client that has no answers.',
    );
  return lines;
}

/** Watches the messages until they have gone or the wait runs out. */
export const watchAlertSmoke = (
  db: Db,
  project: AlertSmokeProject,
  options: WatchOptions,
): Promise<AlertSmokeStatus> =>
  watchUntil(
    {
      read: () => alertSmokeStatus(db, project, options.now()),
      line: alertSmokeProgress,
      done: alertSmokeDone,
    },
    options,
  );
