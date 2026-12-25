import { ALERTS_ON_FLAG, type Engine, type StoredClaim } from '@cq/core';
import type { AlertInput } from '@cq/db/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillPrompt,
  fillWorkspace,
  inRolledBackTransaction,
  setAlertsAside,
  workOutNumbers,
  type FilledRun,
  type TestUser,
  type Tx,
} from '@cq/db/testing';
import type { EmailMessage, SendOutcome } from '@cq/emails/transport';
import type { SlackFailure, SlackMessage } from '@cq/slack';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { alertsJob, type AlertsSummary } from '../src/alerts/alerts';
import type { AlertDeps } from '../src/alerts/deps';
import { NOT_SENT } from '../src/alerts/send';
import { noteSlackLost } from '../src/alerts/slack-lost';
import { mailer } from '../src/reports/mailer';

/*
 * Alerts from the answers in the database to the messages people get (step 14; F7-01 to F7-09), with the
 * real rules and stand-ins for the mail service and Slack. Every test runs in a transaction that is
 * rolled back.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** The Wednesday after the last check, half past two in India. */
const NOW = new Date('2026-12-02T09:00:00Z');
const WEEKS = ['11-03', '11-10', '11-17', '11-24', '12-01'];
const NOTHING: AlertsSummary = { judged: 0, sent: 0, told: 0 };
const BOX = 'v1.a-box-for-a-token';

const refusal = (over: Partial<Extract<SendOutcome, { ok: false }>> = {}): SendOutcome => ({
  ok: false,
  reason: 'later',
  status: 503,
  code: null,
  waitMs: null,
  ...over,
});
const slackSays = (
  kind: SlackFailure['kind'],
  error: string,
  waitMs: number | null = null,
): SlackFailure => ({
  ok: false,
  kind,
  error,
  waitMs,
});

interface Client {
  readonly projectId: string;
  readonly name: string;
  readonly brandId: string;
  readonly rivalId: string;
  readonly questions: readonly string[];
}

async function start(tx: Tx, { live = true, sigma = true, mail = true } = {}) {
  await setAlertsAside(tx);
  await tx`delete from public.ops_flags where key = ${ALERTS_ON_FLAG}`;
  if (live) await tx`insert into public.ops_flags (key, value) values (${ALERTS_ON_FLAG}, '{}')`;
  await tx`update public.ops_alerts set resolved_at = now() where kind = 'low_coverage' and resolved_at is null`;
  await tx`delete from public.noise_params`;
  if (sigma)
    await tx`
      insert into public.noise_params (engine, metric, rho, sigma, rho_clusters, sigma_changes, weeks, source)
      select e::public.noise_engine, 'share_of_voice', null, 0.02, 100, 100, 4, 'repeat'
      from unnest(enum_range(null::public.noise_engine)) e`;

  const priya = await createUser(tx, 'priya', { confirmed: true });
  const { id: workspaceId } = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const rows = await fillWorkspace(tx, priya, workspaceId, { invite: false });
  const corvana: Client = {
    projectId: rows.projectId,
    name: 'Corvana',
    brandId: rows.clientBrandId,
    rivalId: rows.rivalBrandId,
    questions: [
      rows.promptId,
      await fillPrompt(tx, { workspaceId, projectId: rows.projectId }, 'crm for a small clinic'),
    ],
  };
  /** Another client of the same agency, with a question and a rival of its own. */
  const client = async (name: string): Promise<Client> => {
    const [project] = await asUser(
      tx,
      priya,
      (as) => as<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language)
        values (${workspaceId}, ${name}, 'IN', 'en') returning id`,
    );
    const projectId = project!.id;
    const brands = await tx<{ id: string }[]>`
      insert into public.brands (workspace_id, project_id, name, role)
      values (${workspaceId}, ${projectId}, ${name}, 'client'), (${workspaceId}, ${projectId}, 'Dermora', 'rival')
      returning id`;
    const question = await fillPrompt(
      tx,
      { workspaceId, projectId },
      `is there anything like ${brands[0]!.id}`,
    );
    return { projectId, name, brandId: brands[0]!.id, rivalId: brands[1]!.id, questions: [question] };
  };

  type Answer = (engine: Engine, run: number) => Omit<FilledRun, 'engine' | 'run'>;
  /** What every answer names: the client and its rival, or the rival alone. */
  const names = (of: Client, who: 'both' | 'rival' = 'both') => ({
    names: [
      { brand_id: of.rivalId, name: 'PipeLoop', role: 'rival' } as const,
      ...(who === 'both' ? [{ brand_id: of.brandId, name: of.name, role: 'client' } as const] : []),
    ],
  });
  /** One check of a client's every question, on a day of 2026; its links, question by question. */
  const check = async (of: Client, day: string, answer: Answer = () => names(of)) => {
    const links: string[] = [];
    for (const promptId of of.questions) {
      const { linkIds } = await fillCheck(
        tx,
        { workspaceId, projectId: of.projectId },
        { promptId, at: `2026-${day}T06:00:00Z`, runs: everyRun(answer) },
      );
      links.push(...linkIds);
    }
    return links;
  };
  /** Four weeks as usual, then this week's answers, with the numbers of all of them. */
  const weeks = async (of: Client, now: Answer, days: readonly string[] = WEEKS) => {
    for (const day of days.slice(0, -1)) await check(of, day);
    const links = await check(of, days.at(-1)!, now);
    await workOutNumbers(tx, of.projectId, NOW);
    // The weeks before are over, and nobody is told of them now.
    for (const day of days.slice(0, -1))
      await tx`
        insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, outcome)
        values (${of.projectId}, ${workspaceId}, 'weekly',
                date_trunc('week', ${`2026-${day}`}::date)::date, '{}')`;
    return links;
  };

  let clock = NOW;
  const emails: (EmailMessage & { readonly key: string })[] = [];
  const answers: SendOutcome[] = [];
  const posted: (SlackMessage & { readonly token: string })[] = [];
  const slackAnswers: SlackFailure[] = [];
  const checks: (SlackFailure | { readonly ok: true })[] = [];
  const notified: (AlertInput & { readonly subject: string })[] = [];
  const now = () => clock;
  const send = (message: EmailMessage, key: string): Promise<SendOutcome> => {
    const outcome = answers.shift() ?? { ok: true as const, id: `resend-${emails.length + 1}` };
    if (outcome.ok) emails.push({ ...message, key });
    return Promise.resolve(outcome);
  };
  const deps: AlertDeps = {
    db: tx,
    mail: mail ? mailer(send, now) : null,
    slack: {
      post: (token, message) => {
        const failed = slackAnswers.shift();
        if (!failed) posted.push({ ...message, token });
        return Promise.resolve(failed ?? { ok: true, ts: '1764666000.000100' });
      },
      check: () => Promise.resolve(checks.shift() ?? { ok: true }),
      open: (box) => (box === BOX ? 'a-token' : null),
    },
    appUrl: 'https://app.example.com',
    product: { name: 'CiteQuotient' },
    notify: (alert) => notified.push(alert),
    now,
    log: { info: () => undefined, warn: () => undefined },
  };
  const look = alertsJob(deps);
  const connect = async (channels: Readonly<Record<string, string>>) => {
    await asUser(
      tx,
      priya,
      (as) =>
        as`select public.save_slack_connection(${workspaceId}, 'T0NORTHLIGHT', 'Northlight', 'U0BOT', ${BOX})`,
    );
    for (const [projectId, id] of Object.entries(channels))
      await asUser(
        tx,
        priya,
        (as) => as`select public.set_alert_channel(${projectId}, ${id}, ${id.toLowerCase()})`,
      );
  };
  const listed = (projectId: string, user: TestUser, on: boolean) =>
    asUser(tx, priya, (as) => as`select public.set_alert_recipient(${projectId}, ${user.id}, ${on})`);

  return {
    priya,
    workspaceId,
    corvana,
    client,
    names,
    check,
    weeks,
    connect,
    listed,
    look,
    lookAt: (at: Date) => {
      clock = at;
      return look();
    },
    deps,
    emails,
    answers,
    posted,
    slackAnswers,
    checks,
    notified,
    outcome: async (of: Client) => {
      const [row] = await tx<{ outcome: Record<string, unknown> }[]>`
        select outcome from public.alert_checks where project_id = ${of.projectId} order by checked_on desc limit 1`;
      return row?.outcome;
    },
    alerts: () => tx<
      { rule: string; key: string; open: boolean; closing: string | null; told_on: string | null }[]
    >`
      select rule, key, closed_at is null as open, closing, told_on::text from public.alerts
      where workspace_id = ${workspaceId} order by key`,
    notices: () => tx<{ channel: string; state: string; failure: string | null }[]>`
      select channel, state, failure from public.alert_notices
      where workspace_id = ${workspaceId} order by channel, state`,
  };
}

const later = (ms: number) => new Date(NOW.getTime() + ms);
/** Something to wait for, and how it comes. */
const moment = () => {
  let come = (): void => undefined;
  const waited = new Promise<void>((resolve) => (come = resolve));
  return { waited, come: () => come() };
};
const wrongPrice: StoredClaim = {
  fact_field: 'price',
  claimed_value: '₹999/month',
  contradicts: true,
  quote: 'Corvana’s Starter plan costs ₹999/month.',
};

describe('one message per check (F7-01, F7-05, F7-06)', () => {
  it('tells a drop, a new rival and a wrong fact in one email, each with its numbers and its evidence', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      const links = await w.weeks(w.corvana, (engine, run) => ({
        ...w.names(w.corvana, 'rival'),
        strangers: run === 1 ? ['Ledgerly'] : [],
        claims: engine === 'chatgpt' && run < 3 ? [wrongPrice] : [],
      }));
      expect(await w.look()).toEqual({ judged: 1, sent: 1, told: 0 });
      expect(w.emails).toHaveLength(1);
      const [email] = w.emails;
      expect(email).toMatchObject({
        to: w.priya.email,
        subject: 'Corvana CRM: 3 alerts',
        fromName: 'CiteQuotient alerts',
        mailbox: 'alerts',
      });
      const { text } = email!;
      expect(text).toMatch(
        /Share of voice fell from 50% to 0% this week\. Normal weekly swing is about 4 points\./,
      );
      expect(text).toContain(
        'A new brand, Ledgerly, appeared in 8 of 24 answers (33.3%) across 2 prompts, after staying under 1% for 4 weeks. Add it as a rival?',
      );
      expect(text).toContain(
        'ChatGPT says the starter plan costs ₹999 a month (2 of 3 runs, 2 prompts). Your facts sheet says ₹799.',
      );
      const home = `https://app.example.com/w/${w.workspaceId}`;
      expect(text).toContain(`${home}/projects/${w.corvana.projectId}/answers`);
      // The answer that names the new brand.
      const [named] = await tx<{ link_id: string }[]>`
        select facts ->> 'link_id' as link_id from public.alerts
        where workspace_id = ${w.workspaceId} and rule = 'new_rival'`;
      expect(links).toContain(named!.link_id);
      expect(text).toContain(named!.link_id);
      expect(text).toContain('Manage alerts:');
      expect((await w.alerts()).map((alert) => [alert.key, alert.open, alert.told_on])).toEqual([
        ['new_rival:name:ledgerly', true, '2026-12-01'],
        ['sov_drop:all', true, '2026-12-01'],
        ['wrong_fact:chatgpt:price:999', true, '2026-12-01'],
      ]);
      expect(await w.look()).toEqual(NOTHING);
      expect(w.emails).toHaveLength(1);
    });
  });

  it('gathers an agency’s clients in one digest', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      const halvora = await w.client('Halvora');
      for (const of of [w.corvana, halvora]) await w.weeks(of, () => w.names(of, 'rival'));
      expect(await w.look()).toEqual({ judged: 2, sent: 1, told: 0 });
      expect(w.emails.map((email) => email.subject)).toEqual(['2 alerts for 2 clients']);
      expect(w.emails[0]!.text).toContain('2 alerts for 2 clients: Corvana CRM and Halvora.');
    });
  });

  it('says nothing twice within 7 days, and says so when it got worse or is over', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      await w.look();
      expect(w.emails).toHaveLength(1);
      // The week after, still without the client: 7 days later, so not again yet.
      await w.check(w.corvana, '12-08', () => w.names(w.corvana, 'rival'));
      await workOutNumbers(tx, w.corvana.projectId, NOW);
      expect(await w.lookAt(later(7 * 24 * HOUR_MS))).toEqual({ judged: 1, sent: 0, told: 0 });
      expect(await w.alerts()).toMatchObject([{ key: 'sov_drop:all', open: true, told_on: '2026-12-01' }]);
      // The next one is back to normal.
      await w.check(w.corvana, '12-15');
      await workOutNumbers(tx, w.corvana.projectId, NOW);
      expect(await w.lookAt(later(14 * 24 * HOUR_MS))).toEqual({ judged: 1, sent: 0, told: 0 });
      expect(await w.alerts()).toMatchObject([{ open: false, closing: 'recovered' }]);
    });
  });

  it('waits until 9:00 on the reader’s clock in quiet hours, and is told after a mute', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      // Half past eleven at night in India.
      expect(await w.lookAt(new Date('2026-12-02T18:00:00Z'))).toEqual({ judged: 1, sent: 0, told: 0 });
      expect(await w.lookAt(new Date('2026-12-03T03:29:00Z'))).toEqual(NOTHING);
      expect(await w.lookAt(new Date('2026-12-03T03:30:00Z'))).toEqual({ ...NOTHING, sent: 1 });
    });
  });
});

describe('what never reaches the agency', () => {
  it('is nothing at all until the founders switch alerts on; the check is kept', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx, { live: false });
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      expect(await w.look()).toEqual({ judged: 1, sent: 0, told: 0 });
      expect(await w.outcome(w.corvana)).toMatchObject({
        live: false,
        found: [{ key: 'sov_drop:all', told: null }],
      });
      expect(await w.alerts()).toEqual([]);
    });
  });

  it('is a drop while there is too little to compare with (F7-08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'), WEEKS.slice(2));
      expect(await w.look()).toEqual({ judged: 1, sent: 0, told: 0 });
      const kept = (await w.outcome(w.corvana)) as { series: { outcome: string; checks_left: number }[] };
      expect(new Set(kept.series.map((series) => series.outcome))).toEqual(new Set(['learning']));
      expect(kept.series[0]!.checks_left).toBe(1);
      expect(w.emails).toEqual([]);
    });
  });

  it('is anything a partial check saw, until the next whole one; a question that is whole counts (F2-20)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      const ledgerly = (run: number) => ({ strangers: run === 1 ? ['Ledgerly'] : [] });
      const [first] = await w.weeks(w.corvana, (engine, run) => ({
        ...w.names(w.corvana, 'rival'),
        ...ledgerly(run),
        claims: engine === 'chatgpt' && run < 3 ? [wrongPrice] : [],
      }));
      // One question lost an answer: the drop and the new brand wait, and so does what that question says.
      await tx`
        update public.checks c set status = 'partial'
        from public.answer_links l where l.id = ${first!} and c.id = l.check_id`;
      await workOutNumbers(tx, w.corvana.projectId, NOW);
      expect(await w.look()).toEqual({ judged: 1, sent: 1, told: 0 });
      expect((await w.alerts()).map((alert) => alert.key)).toEqual(['wrong_fact:chatgpt:price:999']);
      expect(w.emails[0]!.text).toContain('(2 of 3 runs, 1 prompt)');

      // The week after is whole, the client is back, and the new brand is still there.
      await w.check(w.corvana, '12-08', (_, run) => ({ ...w.names(w.corvana), ...ledgerly(run) }));
      await workOutNumbers(tx, w.corvana.projectId, NOW);
      expect(await w.lookAt(later(7 * 24 * HOUR_MS))).toEqual({ judged: 1, sent: 1, told: 0 });
      expect(w.emails[1]!.text).toContain(
        'A new brand, Ledgerly, appeared in 8 of 24 answers (33.3%) across 2 prompts, after staying under 1% for 4 weeks.',
      );
      expect(w.emails[1]!.text).not.toContain('Share of voice fell');
    });
  });

  it('is an engine that stopped answering: we hear of it, once (F7-09)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      const halvora = await w.client('Halvora');
      for (const of of [w.corvana, halvora]) {
        const links = await w.weeks(of, (engine) => w.names(of, engine === 'chatgpt' ? 'rival' : 'both'));
        // All but one of ChatGPT's answers say nothing.
        await tx`
          update public.answers a set status = 'no_answer'
          from public.answer_links l
          where l.id = any(${tx.array(links)}::uuid[]) and a.id = l.answer_id and l.engine = 'chatgpt' and l.run_index > 1`;
        await tx`insert into public.metric_requests (workspace_id, project_id, week, reasons)
                 values (${w.workspaceId}, ${of.projectId}, '2026-11-30', '{test}')`;
        await workOutNumbers(tx, of.projectId, NOW);
      }
      expect(await w.look()).toEqual({ judged: 2, sent: 0, told: 0 });
      expect(w.notified).toMatchObject([
        {
          kind: 'low_coverage',
          subject: 'chatgpt',
          message:
            'ChatGPT gave too few valid answers in the last check of 2 projects: their share-of-voice alerts are held',
        },
      ]);
      expect(w.notified[0]!.details).toEqual({
        projects: [w.corvana.projectId, halvora.projectId].sort(),
      });
      await w.look();
      expect(w.notified).toHaveLength(1);
      const open = () =>
        tx`select 1 from public.ops_alerts where kind = 'low_coverage' and resolved_at is null`;
      expect(await open()).toHaveLength(1);
      // Both are answered again the week after.
      for (const of of [w.corvana, halvora]) {
        await w.check(of, '12-08');
        await workOutNumbers(tx, of.projectId, NOW);
      }
      await w.lookAt(later(7 * 24 * HOUR_MS));
      expect(await open()).toHaveLength(0);
    });
  });

  it('is a drop on an engine that changed its model: one note for the agency instead (F7-09, SP-36)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      const halvora = await w.client('Halvora');
      for (const of of [w.corvana, halvora]) {
        const links = await w.weeks(of, () => w.names(of, 'rival'));
        await tx`
          update public.answers a set model_label = 'gpt-7'
          from public.answer_links l
          where l.id = any(${tx.array(links)}::uuid[]) and a.id = l.answer_id and l.engine = 'chatgpt'`;
        await tx`insert into public.metric_requests (workspace_id, project_id, week, reasons)
                 values (${w.workspaceId}, ${of.projectId}, '2026-11-30', '{test}')`;
        await workOutNumbers(tx, of.projectId, NOW);
      }
      expect(await w.look()).toEqual({ judged: 2, sent: 1, told: 0 });
      expect((await w.alerts()).filter((alert) => alert.rule === 'sov_drop')).toEqual([]);
      const [email] = w.emails;
      expect(email!.text).toContain('gpt-7');
      expect(email!.text).toContain('Corvana CRM');
      expect(email!.text).toContain('Halvora');
    });
  });
});

describe('Slack (F7-06, sections 4.4 and 4.7)', () => {
  it('posts in the project’s channel what the email says', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA' });
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      expect(await w.look()).toEqual({ judged: 1, sent: 2, told: 0 });
      expect(w.posted).toHaveLength(1);
      expect(w.posted[0]).toMatchObject({ token: 'a-token', channel: 'C0CORVANA' });
      expect(JSON.stringify(w.posted[0]!.blocks)).toContain(
        `<https://app.example.com/w/${w.workspaceId}/projects/${w.corvana.projectId}/answers`,
      );
      expect(w.posted[0]!.text).toContain('Share of voice fell from 50% to 0% this week.');
      expect(await w.notices()).toEqual([
        { channel: 'email', state: 'sent', failure: null },
        { channel: 'slack', state: 'sent', failure: null },
      ]);
    });
  });

  it('falls back to email once the token is revoked, and tells the agency', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA' });
      await w.listed(w.corvana.projectId, w.priya, false);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      w.slackAnswers.push(slackSays('connection', 'token_revoked'));
      // Nobody is on the list, so the Owner gets the alert that Slack did not take, and word of it.
      expect(await w.look()).toEqual({ judged: 1, sent: 1, told: 1 });
      const [alert, notice] = w.emails;
      expect(alert!.text).toContain('Sent by email because our access to your Slack was revoked.');
      expect(alert!.text).toContain('nobody is on the list for these alerts');
      expect(notice).toMatchObject({
        to: w.priya.email,
        subject: 'Slack is disconnected: your alerts now go by email',
      });
      expect(notice!.text).toContain('in Slack (Northlight): our access to your Slack was revoked.');
      expect(await w.look()).toEqual(NOTHING);
    });
  });

  it('hears from Slack that our app was removed, and makes sure', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA' });
      // Connected at the database's own now.
      const event = { team: 'T0NORTHLIGHT', reason: 'app_uninstalled', at: '2099-01-01T00:00:00Z' } as const;
      const own = () => tx<{ lost_reason: string | null }[]>`
        select lost_reason from public.slack_connections where workspace_id = ${w.workspaceId}`;
      expect((await noteSlackLost(w.deps, event)).lost).toBe(0);
      expect(await own()).toEqual([{ lost_reason: null }]);
      w.checks.push(slackSays('later', 'ratelimited'));
      await expect(noteSlackLost(w.deps, event)).rejects.toThrow('ratelimited');
      w.checks.push(slackSays('connection', 'account_inactive'));
      expect((await noteSlackLost(w.deps, { ...event, at: '2020-01-01T00:00:00Z' })).lost).toBe(0);
      expect((await noteSlackLost(w.deps, event)).lost).toBe(1);
      expect(await own()).toEqual([{ lost_reason: 'app_uninstalled' }]);
      expect(await w.look()).toEqual({ ...NOTHING, told: 1 });
      expect(w.emails[0]!.text).toContain('our app was removed from your Slack');
    });
  });

  it('tries again when Slack is busy, and after an hour of trying sends an email', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA' });
      await w.listed(w.corvana.projectId, w.priya, false);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      const busy = slackSays('later', 'ratelimited', 5 * MINUTE_MS);
      w.slackAnswers.push(...Array.from({ length: 5 }, () => busy));
      expect(await w.look()).toEqual({ judged: 1, sent: 0, told: 0 });
      expect(await w.lookAt(later(4 * MINUTE_MS))).toEqual(NOTHING);
      expect(w.slackAnswers).toHaveLength(4);
      for (const minutes of [5, 10, 15]) await w.lookAt(later(minutes * MINUTE_MS));
      expect(w.slackAnswers).toHaveLength(1);
      expect(await w.lookAt(later(HOUR_MS))).toEqual({ ...NOTHING, sent: 1 });
      expect(w.emails[0]!.text).toContain('Sent by email because Slack did not take the message.');
      expect(w.posted).toEqual([]);
    });
  });

  it('keeps no email waiting while Slack does not answer', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA' });
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      const asked = moment();
      const answered = moment();
      const { slack } = w.deps;
      const look = alertsJob({
        ...w.deps,
        slack: {
          ...slack,
          post: async (...message) => {
            asked.come();
            await answered.waited;
            return slack.post(...message);
          },
        },
      });
      const first = look();
      await asked.waited;
      expect(await look()).toEqual({ ...NOTHING, sent: 1 });
      expect(w.emails).toHaveLength(1);
      answered.come();
      expect(await first).toEqual({ judged: 1, sent: 1, told: 0 });
    });
  });

  it('leaves a channel that is closed to us, and tells us of a message Slack finds fault with', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      const halvora = await w.client('Halvora');
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA', [halvora.projectId]: 'C0HALVORA' });
      for (const of of [w.corvana, halvora]) {
        await w.listed(of.projectId, w.priya, false);
        await w.weeks(of, () => w.names(of, 'rival'));
      }
      w.slackAnswers.push(slackSays('channel', 'is_archived'), slackSays('message', 'invalid_blocks'));
      await expect(w.look()).rejects.toThrow('Slack did not take an alert as we wrote it (invalid_blocks)');
      const failing = await tx<{ slack_failure: string | null }[]>`
        select slack_failure from public.alert_settings where workspace_id = ${w.workspaceId} order by slack_failure`;
      expect(failing.map((row) => row.slack_failure)).toEqual(['is_archived', null]);
      // Both alerts went by email in the end, in one or two emails as Slack's answers came.
      expect(w.emails.flatMap((email) => email.text.match(/Share of voice fell/g) ?? [])).toHaveLength(2);
      expect((await w.notices()).filter((notice) => notice.state === 'due')).toEqual([]);
    });
  });

  it('goes by email while the key to the tokens is missing or another one', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA' });
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      await tx`update public.slack_connections set token_box = 'v1.sealed-with-another-key'
               where workspace_id = ${w.workspaceId}`;
      await expect(w.look()).rejects.toThrow('TOKEN_ENCRYPTION_KEY');
      expect(w.posted).toEqual([]);
      expect(w.emails).toHaveLength(1);
      expect(
        await tx`select lost_at from public.slack_connections where workspace_id = ${w.workspaceId}`,
      ).toEqual([{ lost_at: null }]);
    });
  });
});

describe('a mail service that does not take an alert (SP-29)', () => {
  it('is tried again as the same message, and for a day at most', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      w.answers.push(refusal(), refusal());
      await expect(w.look()).rejects.toThrow('the mail service did not take');
      // It is left alone for a minute, and the message until its claim is stale.
      expect(await w.lookAt(later(30_000))).toEqual(NOTHING);
      await expect(w.lookAt(later(2 * MINUTE_MS))).rejects.toThrow('HTTP 503');
      expect(await w.lookAt(later(5 * MINUTE_MS))).toEqual({ ...NOTHING, sent: 1 });
      expect(w.emails[0]!.key).toMatch(/^alert-message\/[0-9a-f-]{36}$/);
    });
  });

  it('is given up after a day of trying, and at once when it refuses the address', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      w.answers.push(...Array.from({ length: 6 }, () => refusal()));
      for (const hours of [0, 6, 12, 18])
        await expect(w.lookAt(later(hours * HOUR_MS))).rejects.toThrow('503');
      expect(await w.notices()).toMatchObject([{ state: 'due' }]);
      await expect(w.lookAt(later(24 * HOUR_MS))).rejects.toThrow('503');
      expect(await w.notices()).toEqual([{ channel: 'email', state: 'failed', failure: NOT_SENT.gave_up }]);
    });
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      w.answers.push(refusal({ reason: 'refused', status: 422 }));
      expect(await w.look()).toEqual({ judged: 1, sent: 0, told: 0 });
      expect(await w.notices()).toEqual([{ channel: 'email', state: 'failed', failure: NOT_SENT.refused }]);
    });
  });

  it('is no reason to keep Slack waiting; without one, emails are given up and say why', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx, { mail: false });
      await w.connect({ [w.corvana.projectId]: 'C0CORVANA' });
      await w.weeks(w.corvana, () => w.names(w.corvana, 'rival'));
      expect(await w.look()).toEqual({ judged: 1, sent: 1, told: 0 });
      expect(await w.notices()).toEqual([
        { channel: 'email', state: 'failed', failure: NOT_SENT.no_email },
        { channel: 'slack', state: 'sent', failure: null },
      ]);
    });
  });
});

describe('a check that cannot be judged', () => {
  it('holds up no other, and is tried again a quarter of an hour later', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const w = await start(tx);
      const halvora = await w.client('Halvora');
      for (const of of [w.corvana, halvora]) await w.weeks(of, () => w.names(of, 'rival'));
      const claims = (value: string) => tx`
        update public.extractions set claims = ${value}::text::jsonb where project_id = ${halvora.projectId}`;
      // A claim that is none.
      await claims('[{"contradicts": true}]');
      await expect(w.look()).rejects.toThrow();
      expect(w.emails.map((email) => email.subject)).toEqual([expect.stringMatching(/^Corvana CRM: /)]);
      expect(await w.outcome(halvora)).toEqual({});

      await claims('[]');
      expect(await w.lookAt(later(14 * MINUTE_MS))).toEqual(NOTHING);
      expect(await w.lookAt(later(15 * MINUTE_MS))).toEqual({ judged: 1, sent: 1, told: 0 });
      expect(w.emails[1]!.subject).toMatch(/^Halvora: /);
    });
  });
});
