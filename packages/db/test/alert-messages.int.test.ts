import { randomUUID } from 'node:crypto';
import { ALERTS_ON_FLAG, type AlertTelling } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ALERT_STALE_MS,
  cancelStoppedAlerts,
  claimAlertEmail,
  claimAlertPost,
  claimLostSlacks,
  closeSlackChannel,
  DIGEST_WAIT_HOURS,
  emailInstead,
  failAlerts,
  failDueAlertEmails,
  loseSlack,
  noteAlertsSent,
  passOverAlertCheck,
  postponeAlerts,
  releaseLostSlack,
  slackConnectionsTo,
  storeAlertCheck,
  watchedProject,
  type AlertCheckId,
  type AlertDecider,
  type AlertDecision,
  type FoundAlert,
  type StoredAlert,
  type WatchedProject,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  connectSlack,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillPrompt,
  fillWorkspace,
  inRolledBackTransaction,
  setAlertsAside,
  workOutNumbers,
  type TestUser,
  type Tx,
} from './support';

// What becomes of a check's findings, and of the messages about them (step 14; F7-05, F7-06, section 4.7).
// The rules themselves are stood in for. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** Half past two in the afternoon in India: nobody's quiet hours. */
const NOW = new Date('2026-12-02T09:00:00Z');
const WEEK = '2026-11-30';
const later = (ms: number) => new Date(NOW.getTime() + ms);
const HOUR = 3_600_000;

const drop = (over: Partial<FoundAlert> = {}): FoundAlert => ({
  rule: 'sov_drop',
  key: 'sov_drop:chatgpt',
  facts: { on: '2026-12-01', engine: 'chatgpt', now: 0.2 },
  ...over,
});
const engine = (projects: { id: string; name: string }[]): FoundAlert => ({
  rule: 'engine_changed',
  key: 'engine_changed:gemini',
  facts: { on: '2026-12-01', engine: 'gemini', projects },
});
const found = (finding: FoundAlert, told: AlertTelling | null = 'new'): AlertDecision => ({
  found: [{ finding, told }],
  quiet: [],
  closed: [],
});
const nothing: AlertDecision = { found: [], quiet: [], closed: [] };

async function start(tx: Tx, { live = true } = {}) {
  await setAlertsAside(tx);
  await tx`delete from public.ops_flags where key = ${ALERTS_ON_FLAG}`;
  if (live) await tx`insert into public.ops_flags (key, value) values (${ALERTS_ON_FLAG}, '{}')`;
  const priya = await createUser(tx, 'priya', { confirmed: true });
  const { id: workspaceId } = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const { projectId, promptId } = await fillWorkspace(tx, priya, workspaceId, { invite: false });

  const add = async (name: string, role: 'admin' | 'member'): Promise<TestUser> => {
    const user = await createUser(tx, name, { confirmed: true });
    await tx`insert into public.members (workspace_id, user_id, role) values (${workspaceId}, ${user.id}, ${role})`;
    return user;
  };
  const listed = (user: TestUser, on = true, project = projectId) =>
    asUser(tx, priya, (as) => as`select public.set_alert_recipient(${project}, ${user.id}, ${on})`);
  const channel = (id: string | null, name: string | null, project = projectId) =>
    asUser(tx, priya, (as) => as`select public.set_alert_channel(${project}, ${id}, ${name})`);

  /** Another client of the agency, watched by whoever set it up. */
  const another = async (name: string): Promise<{ projectId: string; promptId: string }> => {
    const [row] = await asUser(
      tx,
      priya,
      (as) => as<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language)
        values (${workspaceId}, ${name}, 'IN', 'en') returning id`,
    );
    await tx`insert into public.brands (workspace_id, project_id, name, role)
             values (${workspaceId}, ${row!.id}, ${name}, 'client')`;
    const question = await fillPrompt(tx, { workspaceId, projectId: row!.id }, `what is ${name}`);
    return { projectId: row!.id, promptId: question };
  };
  /** A check that the rules can run over. */
  const ready = async (day = '2026-12-01', of = { projectId, promptId }): Promise<AlertCheckId> => {
    const project = { workspaceId, projectId: of.projectId };
    await fillCheck(tx, project, {
      promptId: of.promptId,
      at: `${day}T06:00:00Z`,
      runs: everyRun(() => ({})),
    });
    await workOutNumbers(tx, of.projectId, NOW);
    return { ...project, cadence: 'weekly', check: day < WEEK ? '2026-11-23' : WEEK };
  };
  /** Judges a check, with what the rules would say of it. */
  const judge = async (
    id: AlertCheckId,
    decision: AlertDecision | ((known: readonly StoredAlert[]) => AlertDecision),
    over: { now?: Date; slack?: boolean; seen?: WatchedProject; note?: AlertDecider['note'] } = {},
  ) => {
    const seen = over.seen ?? (await watchedProject(tx, id.projectId))!;
    const asked: { known: readonly StoredAlert[]; state: { live: boolean; muted: boolean } }[] = [];
    const result = await storeAlertCheck(
      tx,
      id,
      { seen, on: '2026-12-01', slack: over.slack ?? true },
      {
        settle: (known, state) => {
          asked.push({ known, state });
          return {
            decision: typeof decision === 'function' ? decision(known) : decision,
            outcome: { state },
          };
        },
        note: over.note ?? ((finding, last) => ({ facts: finding.facts, told: last ? null : 'new' })),
      },
      over.now ?? NOW,
    );
    return { result, known: asked[0]?.known, state: asked[0]?.state };
  };
  const alerts = () => tx<
    {
      id: string;
      key: string;
      project_id: string | null;
      open: boolean;
      closing: string | null;
      facts: Record<string, unknown>;
      told_on: string | null;
      quiet_checks: number;
    }[]
  >`
    select id, key, project_id, closed_at is null as open, closing, facts, told_on::text, quiet_checks
    from public.alerts where workspace_id = ${workspaceId} order by closed_at is null, key`;
  /** Where every message stands, in words: `email priya new due`. */
  const notices = async (names: Record<string, TestUser> = { priya }) => {
    const rows = await tx<
      {
        channel: string;
        user_id: string | null;
        slack: string | null;
        told: string;
        state: string;
        failure: string;
      }[]
    >`
      select channel, user_id, slack_channel_id as slack, told, state, slack_failure as failure
      from public.alert_notices where workspace_id = ${workspaceId}`;
    const nameOf = (id: string) => Object.entries(names).find(([, user]) => user.id === id)?.[0] ?? id;
    return rows
      .map((row) =>
        [row.channel, row.slack ?? nameOf(row.user_id!), row.told, row.state, row.failure]
          .filter(Boolean)
          .join(' '),
      )
      .sort();
  };
  const claim = (now = NOW) => claimAlertEmail(tx, randomUUID(), now);
  /** The post in one channel, as the next in turn; the others wait on. */
  const claimed = async (place: string) => {
    const put = (at: Date) => tx`
      update public.alert_notices set due_at = ${at}
      where workspace_id = ${workspaceId} and slack_channel_id is distinct from ${place} and state = 'due'`;
    await put(later(HOUR));
    const message = (await claimAlertPost(tx, randomUUID(), NOW))!;
    await put(NOW);
    return message;
  };
  const connect = () => asUser(tx, priya, (as) => connectSlack(as, workspaceId));

  return {
    priya,
    workspaceId,
    projectId,
    promptId,
    add,
    listed,
    channel,
    another,
    ready,
    judge,
    alerts,
    notices,
    claim,
    claimed,
    connect,
  };
}

describe('what a check found is kept, once', () => {
  it('is an alert, and a message on its way to the people on the list', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { add, listed, ready, judge, alerts, notices, priya, projectId } = await start(tx);
      const meera = await add('meera', 'member');
      await add('arjun', 'admin');
      await listed(meera);
      const check = await ready();
      expect(await judge(check, found(drop()))).toEqual({
        result: 'stored',
        known: [],
        state: { live: true, muted: false },
      });
      expect(await alerts()).toMatchObject([
        { key: 'sov_drop:chatgpt', project_id: projectId, open: true, facts: { now: 0.2 }, told_on: null },
      ]);
      expect(await notices({ priya, meera })).toEqual(['email meera new due', 'email priya new due']);
      const [kept] = await tx`
        select cadence, checked_on::text as "on", judged_at, outcome from public.alert_checks where project_id = ${projectId}`;
      expect(kept).toEqual({
        cadence: 'weekly',
        on: WEEK,
        judged_at: NOW,
        outcome: { state: { live: true, muted: false } },
      });
      // Another worker had it in hand at the same moment.
      expect((await judge(check, found(drop()))).result).toBe('again');
      expect(await alerts()).toHaveLength(1);
    });
  });

  it('is nothing, and nobody is told anything, until the founders switch alerts on', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ready, judge, alerts, notices, projectId } = await start(tx, { live: false });
      expect((await judge(await ready(), found(drop()))).state).toEqual({ live: false, muted: false });
      expect(await alerts()).toEqual([]);
      expect(await notices()).toEqual([]);
      const [kept] = await tx`select outcome from public.alert_checks where project_id = ${projectId}`;
      expect(kept).toEqual({ outcome: { state: { live: false, muted: false } } });
    });
  });

  it('is judged afresh when what it was judged by has changed since', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, projectId, workspaceId, ready, judge, alerts } = await start(tx);
      const check = await ready();
      const seen = (await watchedProject(tx, projectId))!;
      await asUser(tx, priya, (as) => as`select public.set_alert_rule(${projectId}, 'sov_drop', false)`);
      expect((await judge(check, found(drop()), { seen })).result).toBe('again');
      await asUser(tx, priya, (as) => as`select public.set_alert_rule(${projectId}, 'sov_drop', true)`);
      await tx`insert into public.ignored_names (workspace_id, project_id, name, reason)
               values (${workspaceId}, ${projectId}, 'Ledgerly', 'not_a_brand')`;
      expect((await judge(check, found(drop()), { seen })).result).toBe('again');
      expect(await alerts()).toEqual([]);
      // The answers are read again without the name first.
      expect((await judge(check, nothing)).result).toBe('again');
      await tx`update public.extraction_recomputes set started_at = now(), finished_at = now()
               where project_id = ${projectId}`;
      expect((await judge(check, nothing)).result).toBe('stored');
    });
  });

  it('is passed over while a project has nobody to judge', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ready, judge, projectId } = await start(tx);
      const check = await ready();
      await passOverAlertCheck(tx, check, { live: false }, NOW);
      await passOverAlertCheck(tx, check, { live: true }, NOW);
      expect(await tx`select outcome from public.alert_checks where project_id = ${projectId}`).toEqual([
        { outcome: { live: false } },
      ]);
      expect((await judge(check, nothing)).result).toBe('again');
    });
  });
});

describe('an alert stays the same one for as long as it lasts (F7-05)', () => {
  it('takes the next check’s numbers; a message that still waits is the first it tells', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ready, judge, alerts, notices } = await start(tx);
      await judge(await ready('2026-11-24'), found(drop({ facts: { on: '2026-11-24', now: 0.25 } })));
      const [before] = await alerts();
      const { known } = await judge(await ready(), found(drop(), 'worse'));
      expect(known).toEqual([
        {
          id: before!.id,
          rule: 'sov_drop',
          key: 'sov_drop:chatgpt',
          facts: { on: '2026-11-24', now: 0.25 },
          open: true,
          told: null,
          quiet_checks: 0,
        },
      ]);
      expect(await alerts()).toMatchObject([{ id: before!.id, facts: { on: '2026-12-01', now: 0.2 } }]);
      expect(await notices()).toEqual(['email priya new due']);
    });
  });

  it('counts the checks it was not seen in, and closes with what was still to go out', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ready, judge, alerts, notices } = await start(tx);
      await judge(await ready('2026-11-24'), found(drop({ facts: { on: '2026-11-24' } })));
      const second = await ready();
      await tx
        .savepoint(async (at) => {
          await judge(second, { ...nothing, quiet: [{ key: 'sov_drop:chatgpt', quiet_checks: 1 }] });
          expect(await at`select quiet_checks from public.alerts`.then((rows) => rows.at(-1))).toEqual({
            quiet_checks: 1,
          });
          throw new Error('undo');
        })
        .catch((error: Error) => {
          if (error.message !== 'undo') throw error;
        });
      await judge(second, { ...nothing, closed: [{ key: 'sov_drop:chatgpt', reason: 'recovered' }] });
      expect(await alerts()).toMatchObject([{ open: false, closing: 'recovered' }]);
      expect(await notices()).toEqual(['email priya new cancelled']);
    });
  });

  it('is opened again when it comes back within its 7 days, and is another when it is told as new', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ready, judge, alerts, claim, notices } = await start(tx);
      await judge(await ready('2026-11-24'), found(drop({ facts: { on: '2026-11-26' } })));
      const message = (await claim())!;
      await noteAlertsSent(tx, message, 'resend-1', NOW);
      const [first] = await alerts();
      await tx`select private.close_alerts(array[${first!.id}]::uuid[], 'recovered')`;
      const check = await ready();
      const { known } = await tx.savepoint(async () => judge(check, found(drop(), null)));
      expect(known).toMatchObject([{ open: false, told: { on: '2026-11-26', facts: { on: '2026-11-26' } } }]);
      expect(await alerts()).toMatchObject([
        { id: first!.id, open: true, closing: null, told_on: '2026-11-26', facts: { on: '2026-12-01' } },
      ]);
      expect(await notices()).toEqual(['email priya new sent']);

      await tx`select private.close_alerts(array[${first!.id}]::uuid[], 'recovered')`;
      await tx`delete from public.alert_checks where checked_on = ${WEEK} and project_id = ${check.projectId}`;
      await judge(check, found(drop(), 'new'));
      const both = await alerts();
      expect(both.map((alert) => [alert.id === first!.id, alert.open])).toEqual([
        [true, false],
        [false, true],
      ]);
      expect(await notices()).toEqual(['email priya new due', 'email priya new sent']);
    });
  });

  it('is kept while the project is muted, and told to nobody', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, projectId, ready, judge, alerts, notices } = await start(tx);
      await asUser(tx, priya, (as) => as`select public.mute_alerts(${projectId}, true)`);
      // Muted from the database's own now, which is later than the test's.
      const { state } = await judge(await ready(), found(drop(), null));
      expect(state).toEqual({ live: true, muted: true });
      expect(await alerts()).toMatchObject([{ open: true, told_on: null }]);
      expect(await notices()).toEqual([]);
    });
  });
});

describe('an engine’s change is the workspace’s, told once (F7-09)', () => {
  it('gathers the projects it held alerts of, and reaches a place that had not heard', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, projectId, connect, channel, another, ready, judge, alerts, notices } = await start(tx);
      await connect();
      const halvora = await another('Halvora Skincare');
      await channel('C0HALVORA', 'client-halvora', halvora.projectId);
      const names = {
        corvana: { id: projectId, name: 'Corvana CRM' },
        halvora: { id: halvora.projectId, name: 'Halvora' },
      };
      await judge(await ready(), found(engine([names.corvana])));
      expect(await alerts()).toMatchObject([{ project_id: null, open: false, closing: 'note' }]);
      expect(await notices()).toEqual(['email priya new due']);

      const asked: (StoredAlert | null)[] = [];
      await judge(await ready('2026-12-01', halvora), found(engine([names.halvora])), {
        note: (_, last) => {
          asked.push(last);
          return { facts: engine([names.corvana, names.halvora]).facts, told: null };
        },
      });
      expect(asked).toMatchObject([{ key: 'engine_changed:gemini', told: null }]);
      expect(await alerts()).toMatchObject([{ facts: { projects: [names.corvana, names.halvora] } }]);
      // Priya is on both lists and hears of it once.
      expect(await notices({ priya })).toEqual(['email priya new due', 'slack C0HALVORA new due']);
    });
  });
});

describe('where a message goes', () => {
  it('is 9:00 on each reader’s own clock when it lands in quiet hours', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, add, listed, connect, channel, ready, judge, workspaceId } = await start(tx);
      const sam = await add('sam', 'member');
      await listed(sam);
      await asUser(
        tx,
        sam,
        (as) => as`select public.set_alert_time_zone(${workspaceId}, 'America/New_York')`,
      );
      await connect();
      await channel('C0CORVANA', 'client-corvana');
      // Two in the morning in India, half past three in the afternoon in New York.
      await judge(await ready(), found(drop()), { now: new Date('2026-12-02T20:30:00Z') });
      const rows = await tx<{ place: string; due_at: Date }[]>`
        select coalesce(user_id::text, slack_channel_id) as place, due_at from public.alert_notices
        where workspace_id = ${workspaceId}`;
      expect(new Map(rows.map((row) => [row.place, row.due_at.toISOString()]))).toEqual(
        new Map([
          [priya.id, '2026-12-03T03:30:00.000Z'],
          ['C0CORVANA', '2026-12-03T03:30:00.000Z'],
          [sam.id, '2026-12-02T20:30:00.000Z'],
        ]),
      );
    });
  });

  it('is email alone, saying why, while nothing can be posted in the channel', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, add, listed, connect, channel, ready, judge, notices, workspaceId } = await start(tx);
      const arjun = await add('arjun', 'admin');
      const meera = await add('meera', 'member');
      await listed(priya, false);
      await connect();
      await channel('C0CORVANA', 'client-corvana');
      const check = await ready();
      const trying = async (prepare: () => Promise<unknown>, slack = true) => {
        let seen: string[] = [];
        await tx
          .savepoint(async () => {
            await prepare();
            await judge(check, found(drop()), { slack });
            seen = await notices({ priya, arjun, meera });
            throw new Error('undo');
          })
          .catch((error: Error) => {
            if (error.message !== 'undo') throw error;
          });
        return seen;
      };
      expect(await trying(() => Promise.resolve())).toEqual(['slack C0CORVANA new due']);
      // Nobody is on the list, so the Owner and the Admins get what the channel does not.
      expect(await trying(() => Promise.resolve(), false)).toEqual([
        'email arjun new due token_unreadable',
        'email priya new due token_unreadable',
      ]);
      const lost = () =>
        tx`update public.slack_connections set token_box = null, lost_at = now(), lost_reason = 'token_revoked'
           where workspace_id = ${workspaceId}`;
      expect(await trying(lost)).toEqual([
        'email arjun new due token_revoked',
        'email priya new due token_revoked',
      ]);
      const archived = () =>
        tx`update public.alert_settings set slack_failure = 'is_archived', slack_failed_at = now()
           where workspace_id = ${workspaceId}`;
      expect(await trying(archived)).toEqual([
        'email arjun new due is_archived',
        'email priya new due is_archived',
      ]);
      await listed(meera);
      expect(await trying(archived)).toEqual(['email meera new due is_archived']);
    });
  });
});

describe('one message for each place (F7-05)', () => {
  it('gathers what every client’s check found into one digest', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, add, listed, another, ready, judge, claim, workspaceId, projectId, notices } =
        await start(tx);
      const meera = await add('meera', 'member');
      await listed(meera);
      const halvora = await another('Halvora Skincare');
      await judge(await ready(), {
        ...nothing,
        found: [
          { finding: drop(), told: 'new' },
          { finding: drop({ key: 'sov_drop:gemini' }), told: 'worse' },
        ],
      });
      await judge(await ready('2026-12-01', halvora), found(drop()), { now: later(60_000) });
      expect(await claim(later(-1))).toBeNull();

      const messages = [(await claim(later(60_000)))!, (await claim(later(60_000)))!];
      expect(await claim(later(60_000))).toBeNull();
      const to = (user: TestUser) => messages.find((message) => message.to.email === user.email)!;
      expect(to(priya)).toMatchObject({
        workspace: { id: workspaceId, name: 'Northlight Digital', agency: true },
        to: { email: priya.email, listed: true },
        attempt: 1,
        slackFailure: null,
      });
      expect(
        to(priya)
          .alerts.map((alert) => [alert.project?.name, alert.key, alert.told])
          .sort(),
      ).toEqual([
        ['Corvana CRM', 'sov_drop:chatgpt', 'new'],
        ['Corvana CRM', 'sov_drop:gemini', 'worse'],
        ['Halvora Skincare', 'sov_drop:chatgpt', 'new'],
      ]);
      expect(to(meera).alerts.map((alert) => alert.project?.id)).toEqual([projectId, projectId]);

      for (const message of messages) await noteAlertsSent(tx, message, 'resend-1', later(61_000));
      expect(await notices({ priya, meera })).toEqual([
        'email meera new sent',
        'email meera worse sent',
        'email priya new sent',
        'email priya new sent',
        'email priya worse sent',
      ]);
      expect(
        await tx`select distinct told_on::text, told_facts = facts as same from public.alerts
                      where workspace_id = ${workspaceId}`,
      ).toEqual([{ told_on: '2026-12-01', same: true }]);
    });
  });

  it('waits for the workspace’s other checks under way, for three hours at most', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { another, ready, judge, claim, workspaceId } = await start(tx);
      const halvora = await another('Halvora Skincare');
      await judge(await ready(), found(drop()));
      const under = { workspaceId, projectId: halvora.projectId };
      const asked = (at: string) =>
        fillCheck(tx, under, { promptId: halvora.promptId, at, runs: everyRun(() => ({})), open: true });
      const trying = async (work: () => Promise<void>) => {
        await tx
          .savepoint(async () => {
            await work();
            throw new Error('undo');
          })
          .catch((error: Error) => {
            if (error.message !== 'undo') throw error;
          });
      };
      await trying(async () => {
        // Asked two hours before.
        await asked('2026-12-02T07:00:00Z');
        expect(await claim()).toBeNull();
        expect(await claim(later(DIGEST_WAIT_HOURS * HOUR - 1000))).toBeNull();
        expect(await claim(later(DIGEST_WAIT_HOURS * HOUR))).not.toBeNull();
      });
      await trying(async () => {
        await asked('2026-12-02T07:00:00Z');
        await tx`insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, outcome)
                 values (${halvora.projectId}, ${workspaceId}, 'weekly', ${WEEK}, '{}')`;
        expect(await claim()).not.toBeNull();
      });
      await trying(async () => {
        // Begun after the alert was found, or long before it: no part of the same round.
        await asked('2026-12-02T10:00:00Z');
        await asked('2026-12-02T05:00:00Z');
        expect(await claim()).not.toBeNull();
      });
    });
  });

  it('is tried again as the same message when it was cut off or put off', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ready, judge, claim, notices } = await start(tx);
      await judge(await ready('2026-11-24'), found(drop({ facts: { on: '2026-11-24' } })));
      const first = (await claim())!;
      // Another alert for the same place, while the first message is on its way.
      await judge(await ready(), found(drop({ key: 'sov_drop:gemini' })));
      const second = (await claim())!;
      expect(second.id).not.toBe(first.id);
      expect(second.alerts.map((alert) => alert.key)).toEqual(['sov_drop:gemini']);
      expect(await claim(later(ALERT_STALE_MS - 1000))).toBeNull();
      const again = (await claim(later(ALERT_STALE_MS)))!;
      expect(again).toMatchObject({ attempt: 2 });
      expect([first.id, second.id]).toContain(again.id);
      expect(again.alerts).toHaveLength(1);

      const other = (await claim(later(ALERT_STALE_MS)))!;
      await postponeAlerts(tx, other.id, later(HOUR));
      // The one taken up again is still on its way, and this one waits.
      expect(await claim(later(2 * ALERT_STALE_MS - 1000))).toBeNull();
      await failAlerts(tx, again.id, 'the mail service refused it');
      expect(await claim(later(HOUR))).toMatchObject({ id: other.id, attempt: 3 });
      expect(await notices()).toEqual(['email priya new due', 'email priya new failed']);
    });
  });

  it('is called off when nobody is left to read it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, add, listed, another, ready, judge, notices, workspaceId } = await start(tx);
      const meera = await add('meera', 'member');
      await listed(meera);
      const halvora = await another('Halvora Skincare');
      await judge(await ready(), found(drop()));
      await judge(await ready('2026-12-01', halvora), found(drop()));
      expect(await cancelStoppedAlerts(tx)).toBe(0);
      await tx`update public.members set status = 'suspended' where user_id = ${meera.id}`;
      await tx`update public.projects set status = 'archived' where id = ${halvora.projectId}`;
      expect(await cancelStoppedAlerts(tx)).toBe(2);
      expect(await notices({ priya, meera })).toEqual([
        'email meera new cancelled',
        'email priya new cancelled',
        'email priya new due',
      ]);
      expect(await failDueAlertEmails(tx, 'no way to send emails', later(-1))).toBe(0);
      expect(await failDueAlertEmails(tx, 'no way to send emails', NOW)).toBe(1);
      expect(
        await tx`select failure from public.alert_notices
                      where workspace_id = ${workspaceId} and state = 'failed'`,
      ).toEqual([{ failure: 'no way to send emails' }]);
    });
  });
});

describe('what Slack does not take goes by email (section 4.4)', () => {
  const REFUSED = { error: 'no_text', words: 'Slack did not take the message' };
  const ARCHIVED = { error: 'is_archived', words: 'the channel is archived' };
  const REVOKED = { error: 'token_revoked', words: 'our access to your Slack was revoked' };

  /** Two clients, each with a channel; Priya reads the first one's alerts by email too. */
  async function posting(tx: Tx) {
    const world = await start(tx);
    const { connect, channel, another, listed, ready, judge, priya, add } = world;
    const arjun = await add('arjun', 'admin');
    await connect();
    await channel('C0CORVANA', 'client-corvana');
    const halvora = await another('Halvora Skincare');
    await listed(priya, false, halvora.projectId);
    await channel('C0HALVORA', 'client-halvora', halvora.projectId);
    await judge(await ready(), found(drop()));
    await judge(await ready('2026-12-01', halvora), found(drop()));
    return { ...world, arjun, halvora, all: () => world.notices({ priya, arjun }) };
  }

  it('one message alone, when Slack found fault with it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { claimed, all } = await posting(tx);
      const message = await claimed('C0HALVORA');
      expect(message.to).toEqual({
        channelId: 'C0HALVORA',
        tokenBox: 'v1.a-box-for-a-token',
        lost: null,
      });
      await emailInstead(tx, message.id, REFUSED, NOW);
      expect(await all()).toEqual([
        'email arjun new due no_text',
        'email priya new due',
        'email priya new due no_text',
        'slack C0CORVANA new due',
        'slack C0HALVORA new failed',
      ]);
    });
  });

  it('nothing twice: whoever was emailed about it anyway gets no second one', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { claim, claimed, notices } = await posting(tx);
      await noteAlertsSent(tx, (await claim())!, 'resend-1', NOW);
      expect(await claim()).toBeNull();
      await emailInstead(tx, (await claimed('C0CORVANA')).id, REFUSED, NOW);
      expect(await notices()).toEqual([
        expect.stringContaining('priya new sent'),
        'slack C0CORVANA new failed',
        'slack C0HALVORA new due',
      ]);
    });
  });

  it('everything for a channel that is closed to us, until another is picked', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { claimed, all, workspaceId, channel, projectId } = await posting(tx);
      const message = await claimed('C0CORVANA');
      await closeSlackChannel(tx, { id: message.id, workspaceId, channelId: 'C0CORVANA' }, ARCHIVED, NOW);
      expect(await all()).toEqual([
        'email priya new due is_archived',
        'slack C0CORVANA new failed',
        'slack C0HALVORA new due',
      ]);
      const failing = () => tx`
        select slack_failure, slack_failed_at from public.alert_settings where project_id = ${projectId}`;
      expect(await failing()).toEqual([{ slack_failure: 'is_archived', slack_failed_at: NOW }]);
      await channel('C0NEW', 'client-corvana-2');
      expect(await failing()).toEqual([{ slack_failure: null, slack_failed_at: null }]);
    });
  });

  it('everything once our access is revoked, and the agency is told once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, arjun, claimed, all, workspaceId, connect } = await posting(tx);
      const [connection] = await slackConnectionsTo(tx, 'T0NORTHLIGHT').then((every) =>
        every.filter((each) => each.workspaceId === workspaceId),
      );
      expect(connection).toMatchObject({ tokenBox: 'v1.a-box-for-a-token' });
      const message = await claimed('C0CORVANA');
      const by = { workspaceId, tokenBox: 'v1.a-box-for-a-token', messageId: message.id };
      expect(await loseSlack(tx, { ...by, tokenBox: 'v1.another-box' }, REVOKED, NOW)).toBe(false);
      expect(await loseSlack(tx, by, REVOKED, NOW)).toBe(true);
      expect(await loseSlack(tx, by, REVOKED, NOW)).toBe(false);
      expect(await all()).toEqual([
        'email arjun new due token_revoked',
        'email priya new due token_revoked',
        'email priya new due token_revoked',
        'slack C0CORVANA new failed',
        'slack C0HALVORA new failed',
      ]);

      const own = (every: Awaited<ReturnType<typeof claimLostSlacks>>) =>
        every.filter((each) => each.workspaceId === workspaceId);
      const [lost] = own(await claimLostSlacks(tx, NOW));
      expect(lost).toEqual({
        workspaceId,
        workspaceName: 'Northlight Digital',
        teamName: 'Northlight',
        reason: 'token_revoked',
        lostAt: NOW,
        projects: ['Corvana CRM', 'Halvora Skincare'],
        tell: [
          { userId: priya.id, email: priya.email },
          { userId: arjun.id, email: arjun.email },
        ],
      });
      expect(own(await claimLostSlacks(tx, NOW))).toEqual([]);
      await releaseLostSlack(tx, lost!);
      expect(own(await claimLostSlacks(tx, NOW))).toHaveLength(1);
      await connect();
      expect(own(await claimLostSlacks(tx, NOW))).toEqual([]);
    });
  });

  it('what still waited when somebody disconnected Slack', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, claimed, all, workspaceId } = await posting(tx);
      await asUser(tx, priya, (as) => as`select public.remove_slack_connection(${workspaceId})`);
      const message = await claimed('C0HALVORA');
      expect(message.to).toEqual({ channelId: 'C0HALVORA', tokenBox: null, lost: null });
      await emailInstead(tx, message.id, { error: 'not_connected', words: 'Slack was disconnected' }, NOW);
      expect((await all()).filter((each) => each.includes('not_connected'))).toEqual([
        'email arjun new due not_connected',
        'email priya new due not_connected',
      ]);
    });
  });

  it('an engine’s note goes to the readers of the projects whose channel it was', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, add, listed, connect, channel, another, ready, judge, claimed, notices, projectId } =
        await start(tx);
      const meera = await add('meera', 'member');
      await connect();
      await channel('C0CORVANA', 'client-corvana');
      await listed(meera);
      const halvora = await another('Halvora Skincare');
      const both = [
        { id: projectId, name: 'Corvana CRM' },
        { id: halvora.projectId, name: 'Halvora Skincare' },
      ];
      await listed(priya, false);
      await judge(await ready(), found(engine(both)));
      await emailInstead(tx, (await claimed('C0CORVANA')).id, REFUSED, NOW);
      expect(await notices({ priya, meera })).toEqual([
        'email meera new due no_text',
        'slack C0CORVANA new failed',
      ]);
    });
  });
});
