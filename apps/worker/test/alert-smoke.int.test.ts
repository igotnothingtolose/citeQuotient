import { readFileSync } from 'node:fs';
import {
  DATABASE_URL,
  asUser,
  connectSlack,
  createUser,
  inRolledBackTransaction,
  setAlertsAside,
  type Tx,
} from '@cq/db/testing';
import type { EmailMessage } from '@cq/emails/transport';
import type { SlackFailure, SlackMessage } from '@cq/slack';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { alertsJob } from '../src/alerts/alerts';
import { mailer } from '../src/reports/mailer';
import {
  ALERT_SMOKE_WORKSPACE,
  alertSmokeReport,
  alertSmokeStatus,
  fileSamples,
  prepareAlertSmoke,
  watchAlertSmoke,
} from '../src/smoke/alerts';

/*
 * `pnpm alerts:smoke` against the database, with the worker's own job and stand-ins for the mail service
 * and Slack: what the founders' try on staging does (step 14, testing instruction 2).
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** A Wednesday, half past two in India. */
const NOW = new Date('2026-12-30T09:00:00Z');
const BOX = 'v1.a-box-for-a-token';

/** The words of the requirements' samples, without whom they are about and what they lead to. */
const samples = (
  JSON.parse(
    readFileSync(new URL('../../../fixtures/spec-examples/f7-alerts.json', import.meta.url), 'utf8'),
  ) as { examples: { expected: string }[] }
).examples.map(({ expected }) =>
  expected
    .slice(expected.indexOf(': ') + 2)
    .replace(/ (See the answers\.|Add it as a rival\?)$/, '')
    .replace(/^./, (first) => first.toUpperCase()),
);

async function start(tx: Tx, now = NOW) {
  await setAlertsAside(tx);
  const founder = await createUser(tx, 'founder', { confirmed: true });
  await tx`insert into public.platform_admins (user_id, note) values (${founder.id}, 'alerts smoke test')`;
  const project = await prepareAlertSmoke(tx, founder.id);
  const emails: EmailMessage[] = [];
  const posted: SlackMessage[] = [];
  const slackAnswers: SlackFailure[] = [];
  const look = alertsJob({
    db: tx,
    mail: mailer(
      (message) => {
        emails.push(message);
        return Promise.resolve({ ok: true as const, id: `resend-${emails.length}` });
      },
      () => now,
    ),
    slack: {
      post: (_, message) => {
        const failed = slackAnswers.shift();
        if (!failed) posted.push(message);
        return Promise.resolve(failed ?? { ok: true, ts: '1767085200.000100' });
      },
      check: () => Promise.resolve({ ok: true }),
      open: (box) => (box === BOX ? 'a-token' : null),
    },
    appUrl: 'https://app.example.com',
    product: { name: 'CiteQuotient' },
    notify: () => undefined,
    now: () => now,
    log: { info: () => undefined, warn: () => undefined },
  });
  return {
    founder,
    project,
    emails,
    posted,
    slackAnswers,
    look,
    /** As the founder does it on “Rules and channels”. */
    pickChannel: async () => {
      await asUser(tx, founder, (as) => connectSlack(as, project.workspaceId));
      await asUser(
        tx,
        founder,
        (as) => as`select public.set_alert_channel(${project.projectId}, 'C0CLIENTS', 'client-alerts')`,
      );
    },
    report: async () => alertSmokeReport(await alertSmokeStatus(tx, project, now), project),
  };
}

describe('pnpm alerts:smoke (step 14 testing instruction 2)', () => {
  it('sends the three samples in one email and one Slack message, word for word', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { founder, project, pickChannel, look, emails, posted, report } = await start(tx);
      await pickChannel();
      await fileSamples(tx, project, NOW);
      expect(await look()).toEqual({ judged: 0, sent: 2, told: 0 });

      expect(emails).toMatchObject([{ to: founder.email, subject: 'Corvana CRM: 3 alerts' }]);
      expect(posted.map(({ channel }) => channel)).toEqual(['C0CLIENTS']);
      const { text, blocks } = posted[0]!;
      expect(samples).toHaveLength(3);
      for (const words of samples) {
        expect(emails[0]!.text).toContain(words);
        expect(text).toContain(words);
        expect(JSON.stringify(blocks)).toContain(words);
      }
      expect(await report()).toEqual([
        '  Slack #client-alerts: 3 alerts in one message, sent at 2026-12-30 09:00 UTC.',
        `  Email to ${founder.email}: 3 alerts in one message, sent at 2026-12-30 09:00 UTC.`,
        expect.stringMatching(/^Read them beside section 5 /),
      ]);
    });
  });

  it('comes by email, and says why, once our app was removed from that Slack', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { founder, project, pickChannel, slackAnswers, look, emails, posted, report } = await start(tx);
      await pickChannel();
      slackAnswers.push({ ok: false, kind: 'connection', error: 'account_inactive', waitMs: null });
      await fileSamples(tx, project, NOW);
      expect(await look()).toEqual({ judged: 0, sent: 1, told: 1 });
      expect(posted).toEqual([]);
      expect(emails.map(({ subject }) => subject)).toEqual([
        'Corvana CRM: 3 alerts',
        expect.stringContaining('Slack'),
      ]);
      expect(emails[0]!.text).toContain('Sent by email because our app was removed from your Slack.');
      expect(await report()).toEqual([
        '  Slack #client-alerts: 3 alerts in one message, not sent: our app was removed from your Slack.',
        `  Email to ${founder.email}: 3 alerts in one message, sent at 2026-12-30 09:00 UTC in place of Slack ` +
          '(our app was removed from your Slack).',
        expect.stringMatching(/^Read them beside section 5 /),
      ]);
    });
  });

  it('starts afresh each time, whatever was done about the last samples', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { founder, project, look, emails } = await start(tx);
      await fileSamples(tx, project, NOW);
      await look();
      // Somebody adds the new brand and corrects the facts sheet, which closes two of the three.
      await tx`
        insert into public.brands (workspace_id, project_id, name, role)
        values (${project.workspaceId}, ${project.projectId}, 'Ledgerly', 'rival')`;
      await tx`update public.facts set value = 'Starter plan: ₹499 a month' where id = ${project.factId}`;
      const alerts = () => tx<{ rule: string; open: boolean }[]>`
        select rule, closed_at is null as open from public.alerts
        where project_id = ${project.projectId} order by rule`;
      expect(await alerts()).toEqual([
        { rule: 'sov_drop', open: true },
        { rule: 'new_rival', open: false },
        { rule: 'wrong_fact', open: false },
      ]);

      const again = await prepareAlertSmoke(tx, founder.id);
      expect(again).toMatchObject({ workspaceId: project.workspaceId, projectId: project.projectId });
      await fileSamples(tx, again, NOW);
      expect((await alerts()).map(({ open }) => open)).toEqual([true, true, true]);
      const brands = await tx<{ name: string }[]>`
        select name from public.brands where project_id = ${project.projectId} order by name`;
      expect(brands.map(({ name }) => name)).toEqual(['Corvana CRM', 'PipeLoop']);
      expect(await look()).toMatchObject({ sent: 1 });
      expect(emails).toHaveLength(2);
      const owned = await tx<{ name: string }[]>`
        select w.name from public.workspaces w join public.members m on m.workspace_id = w.id
        where m.user_id = ${founder.id}`;
      expect(owned).toEqual([{ name: ALERT_SMOKE_WORKSPACE }]);
    });
  });

  it('says when quiet hours hold the messages, and that a muted client keeps them in its inbox', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // 2 a.m. in India: they go at 9.
      const night = new Date('2026-12-29T20:30:00Z');
      const { founder, project, look, report } = await start(tx, night);
      await fileSamples(tx, project, night);
      expect(await look()).toEqual({ judged: 0, sent: 0, told: 0 });
      const lines: string[] = [];
      const status = await watchAlertSmoke(tx, project, {
        timeoutMs: 60_000,
        everyMs: 5_000,
        now: () => night,
        sleep: () => Promise.reject(new Error('there is nothing to wait for')),
        log: (line) => lines.push(line),
      });
      expect(status.messages).toMatchObject([{ state: 'due', alerts: 3 }]);
      expect(lines).toEqual([
        `20:30:00 UTC  Email to ${founder.email}: held by quiet hours until 2026-12-30 03:30 UTC.`,
      ]);
      expect((await report()).join('\n')).toMatch(
        /held by quiet hours until 2026-12-30 03:30 UTC\.\nCorvana CRM has no Slack channel yet\. .+\nTo have them now, /,
      );

      await asUser(tx, founder, (as) => as`select public.mute_alerts(${project.projectId}, true)`);
      expect((await report())[0]).toContain('called off, by a mute');
      await fileSamples(tx, project, new Date());
      const muted = await alertSmokeStatus(tx, project, new Date());
      expect(muted.messages).toEqual([]);
      expect(alertSmokeReport(muted, project)[0]).toMatch(/^ {2}Corvana CRM is muted until 20\d\d-/);
    });
  });
});
