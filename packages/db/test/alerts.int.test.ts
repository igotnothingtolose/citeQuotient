import {
  ALERTS_ON_FLAG,
  ALERT_MAX_RECIPIENTS,
  ALERT_MUTE_DAYS,
  DEFAULT_QUIET_FROM,
  QUIET_FROM_HOURS,
  SWITCHED_RULES,
} from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  connectSlack,
  createUser,
  createWorkspace,
  fillAlert,
  fillNotice,
  fillWorkspace,
  inRolledBackTransaction,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// Step 14's rules in the database: who says how a project is watched, what is taken back when it is
// muted or a rule goes off, what closes an alert, and who may touch the Slack token (F7-05, F7-07, F7-11,
// SP-05, SP-30). Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;

async function join(tx: Tx, workspaceId: string, name: string, role: 'admin' | 'member', status = 'active') {
  const user = await createUser(tx, name, { confirmed: true });
  await tx`insert into public.members (workspace_id, user_id, role, status)
           values (${workspaceId}, ${user.id}, ${role}, ${status})`;
  return user;
}

async function agency(tx: Tx) {
  const owner = await createUser(tx, 'priya', { confirmed: true });
  const { id: workspaceId } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
  const { projectId, clientBrandId, rivalBrandId } = await fillWorkspace(tx, owner, workspaceId, {
    invite: false,
  });
  return {
    owner,
    admin: await join(tx, workspaceId, 'arjun', 'admin'),
    member: await join(tx, workspaceId, 'meera', 'member'),
    workspaceId,
    projectId,
    clientBrandId,
    rivalBrandId,
  };
}
type Agency = Awaited<ReturnType<typeof agency>>;

const settings = async (tx: Tx, projectId: string) => {
  const [row] = await tx<
    {
      sov_drop: boolean;
      new_rival: boolean;
      wrong_fact: boolean;
      quiet_from: number | null;
      channel: string | null;
      failure: string | null;
      muted_days: number | null;
      muted_by: string | null;
    }[]
  >`
    select sov_drop, new_rival, wrong_fact, quiet_from, slack_channel_name as channel, slack_failure as failure,
           extract(epoch from muted_until - now())::int / 86400 as muted_days, muted_by
    from public.alert_settings where project_id = ${projectId}`;
  return row;
};
const recipients = (tx: Tx, projectId: string) =>
  tx<{ user_id: string }[]>`
    select user_id from public.alert_recipients where project_id = ${projectId} order by created_at, user_id`.then(
    (rows) => rows.map((row) => row.user_id),
  );
const alert = (tx: Tx, id: string) =>
  tx<{ closing: string | null; closed_by: string | null }[]>`
    select closing, closed_by from public.alerts where id = ${id}`.then((rows) => rows[0]!);
const stateOf = (tx: Tx, noticeId: string) =>
  tx<{ state: string }[]>`select state from public.alert_notices where id = ${noticeId}`.then(
    (rows) => rows[0]!.state,
  );
const actions = (tx: Tx, workspaceId: string) =>
  tx<{ action: string }[]>`
    select action from public.audit_log
    where workspace_id = ${workspaceId} and (action like 'alerts.%' or action like 'slack.%') order by id`.then(
    (rows) => rows.map((row) => row.action),
  );

const setRule = (as: Tx, a: Pick<Agency, 'projectId'>, rule: string, on: boolean) =>
  as`select public.set_alert_rule(${a.projectId}, ${rule}, ${on})`;
const quietFrom = (as: Tx, a: Pick<Agency, 'projectId'>, hour: number | null) =>
  as`select public.set_alert_quiet_hours(${a.projectId}, ${hour})`;
const recipient = (as: Tx, a: Pick<Agency, 'projectId'>, user: TestUser, on: boolean) =>
  as`select public.set_alert_recipient(${a.projectId}, ${user.id}, ${on})`;
const channel = (as: Tx, a: Pick<Agency, 'projectId'>, id: string | null, name: string | null) =>
  as`select public.set_alert_channel(${a.projectId}, ${id}, ${name})`;
const mute = (as: Tx, a: Pick<Agency, 'projectId'>, on: boolean) =>
  as`select public.mute_alerts(${a.projectId}, ${on})`;

describe('a project is watched from its first day (F7-07)', () => {
  it('has every rule on, quiet hours, no Slack, and emails to whoever set it up', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      expect(await settings(tx, a.projectId)).toEqual({
        sov_drop: true,
        new_rival: true,
        wrong_fact: true,
        quiet_from: DEFAULT_QUIET_FROM,
        channel: null,
        failure: null,
        muted_days: null,
        muted_by: null,
      });
      expect(await recipients(tx, a.projectId)).toEqual([a.owner.id]);

      const [own] = await asUser(
        tx,
        a.admin,
        (as) => as<{ id: string }[]>`
          insert into public.projects (workspace_id, brand_name, market, language)
          values (${a.workspaceId}, 'Halvora Skincare', 'IN', 'en') returning id`,
      );
      expect(await recipients(tx, own!.id)).toEqual([a.admin.id]);
      // One that the seed or a worker makes has nobody signed in: its Owner gets them.
      const [ours] = await tx<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language)
        values (${a.workspaceId}, 'Brindle Pet Foods', 'UK', 'en') returning id`;
      expect(await recipients(tx, ours!.id)).toEqual([a.owner.id]);
    });
  });

  it('leaves out the hidden project of an instant audit', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const [hidden] = await tx<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language, status, kind)
        values (${a.workspaceId}, 'Corvana', 'IN', 'en', 'archived', 'audit') returning id`;
      expect(await settings(tx, hidden!.id)).toBeUndefined();
      expect(await recipients(tx, hidden!.id)).toEqual([]);
    });
  });
});

describe('who changes how it is watched (step 03 section 4.3)', () => {
  it('is the Owner and the Admins', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.owner, (as) => connectSlack(as, a.workspaceId));
      const changes: ((as: Tx) => Promise<unknown>)[] = [
        (as) => setRule(as, a, 'sov_drop', false),
        (as) => quietFrom(as, a, 22),
        (as) => recipient(as, a, a.owner, false),
        (as) => channel(as, a, 'C0CORVANA', 'client-corvana'),
        (as) => mute(as, a, true),
      ];
      for (const change of changes) {
        expect((await refusal(asUser(tx, a.member, change))).hint).toBe('not_admin');
        await asUser(tx, a.admin, change);
      }
      expect(await settings(tx, a.projectId)).toEqual({
        sov_drop: false,
        new_rival: true,
        wrong_fact: true,
        quiet_from: 22,
        channel: 'client-corvana',
        failure: null,
        muted_days: ALERT_MUTE_DAYS,
        muted_by: a.admin.id,
      });
      expect(await actions(tx, a.workspaceId)).toEqual([
        'slack.connected',
        'alerts.rule_changed',
        'alerts.quiet_hours_changed',
        'alerts.recipient_removed',
        'alerts.channel_changed',
        'alerts.muted',
      ]);
    });
  });

  it('takes no rule, hour or channel that there is not', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const hint = async (change: (as: Tx) => Promise<unknown>) =>
        (await refusal(asUser(tx, a.owner, change))).hint;
      // The engine note comes with the share-of-voice rule: it has no switch of its own.
      expect(await hint((as) => setRule(as, a, 'engine_changed', false))).toBe('alert_rule');
      for (const hour of [9, 17, 24]) expect(await hint((as) => quietFrom(as, a, hour))).toBe('quiet_hours');
      expect(await hint((as) => channel(as, a, 'C0CORVANA', 'client-corvana'))).toBe('slack_not_connected');
      await asUser(tx, a.owner, (as) => connectSlack(as, a.workspaceId));
      expect(await hint((as) => channel(as, a, '#general', 'general'))).toBe('slack_channel');
      expect(await hint((as) => channel(as, a, 'C0CORVANA', null))).toBe('slack_channel');

      for (const rule of SWITCHED_RULES) await asUser(tx, a.owner, (as) => setRule(as, a, rule, false));
      for (const hour of [...QUIET_FROM_HOURS, null]) {
        await asUser(tx, a.owner, (as) => quietFrom(as, a, hour));
        expect((await settings(tx, a.projectId))?.quiet_from).toBe(hour);
      }
    });
  });

  it('refuses a project that is archived', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await tx`update public.projects set status = 'archived' where id = ${a.projectId}`;
      expect((await refusal(asUser(tx, a.owner, (as) => mute(as, a, true)))).hint).toBe('project_closed');
    });
  });

  it('nobody writes a table by hand, and an anonymous key calls nothing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await fillAlert(tx, a);
      for (const write of [
        (as: Tx) => as`update public.alert_settings set sov_drop = false where project_id = ${a.projectId}`,
        (as: Tx) => as`insert into public.alert_recipients (project_id, user_id, workspace_id)
                       values (${a.projectId}, ${a.admin.id}, ${a.workspaceId})`,
        (as: Tx) => as`update public.alerts set closed_at = now(), closing = 'recovered' where id = ${id}`,
        (as: Tx) => as`delete from public.alerts where id = ${id}`,
      ])
        await expect(asUser(tx, a.owner, write)).rejects.toThrow(DENIED);
      await expect(asAnon(tx, (as) => mute(as, a, true))).rejects.toThrow(DENIED);
      await expect(asAnon(tx, (as) => as`select public.client_alerts_on()`)).rejects.toThrow(DENIED);
    });
  });
});

describe('who gets the emails (F7-06)', () => {
  it('members put themselves on the list and off it; only an Admin does it for others', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.member, (as) => recipient(as, a, a.member, true));
      await asUser(tx, a.member, (as) => recipient(as, a, a.member, true));
      expect(await recipients(tx, a.projectId)).toHaveLength(2);
      const other = refusal(asUser(tx, a.member, (as) => recipient(as, a, a.owner, false)));
      expect((await other).hint).toBe('not_admin');
      await asUser(tx, a.admin, (as) => recipient(as, a, a.owner, false));
      await asUser(tx, a.admin, (as) => recipient(as, a, a.owner, false));
      expect(await recipients(tx, a.projectId)).toEqual([a.member.id]);
      // What changed nothing is not in the audit log.
      expect(await actions(tx, a.workspaceId)).toEqual([
        'alerts.recipient_added',
        'alerts.recipient_removed',
      ]);
    });
  });

  it('are members of the workspace, at most as many as a message goes to', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const stranger = await createUser(tx, 'stranger');
      const suspended = await join(tx, a.workspaceId, 'dev', 'member', 'suspended');
      for (const user of [stranger, suspended])
        expect((await refusal(asUser(tx, a.owner, (as) => recipient(as, a, user, true)))).hint).toBe(
          'alert_recipient',
        );
      await tx`
        with people as (
          insert into auth.users (id, email)
          select gen_random_uuid(), 'crowd.' || gen_random_uuid() || '@example.com'
          from generate_series(2, ${ALERT_MAX_RECIPIENTS})
          returning id
        ), joined as (
          insert into public.members (workspace_id, user_id, role) select ${a.workspaceId}, id, 'member' from people
          returning workspace_id, user_id
        )
        select count(*) from joined`;
      await tx`
        insert into public.alert_recipients (project_id, user_id, workspace_id)
        select ${a.projectId}, user_id, workspace_id from public.members
        where workspace_id = ${a.workspaceId} and user_id not in (${a.owner.id}, ${a.admin.id}, ${a.member.id})
          and status = 'active'`;
      expect(await recipients(tx, a.projectId)).toHaveLength(ALERT_MAX_RECIPIENTS);
      expect(await refusal(asUser(tx, a.owner, (as) => recipient(as, a, a.member, true)))).toMatchObject({
        hint: 'alert_recipients_full',
        detail: { limit: ALERT_MAX_RECIPIENTS },
      });
      // Somebody who is on the full list already is told no such thing.
      await asUser(tx, a.owner, (as) => recipient(as, a, a.owner, true));
    });
  });

  it('get nothing that was still to go once they are off the list, or gone', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.owner, (as) => recipient(as, a, a.member, true));
      const id = await fillAlert(tx, a);
      const mine = await fillNotice(tx, id, { user: a.member });
      const owners = await fillNotice(tx, id, { user: a.owner });
      await asUser(tx, a.member, (as) => recipient(as, a, a.member, false));
      expect([await stateOf(tx, mine), await stateOf(tx, owners)]).toEqual(['cancelled', 'due']);

      await asUser(tx, a.owner, (as) => recipient(as, a, a.member, true));
      await tx`delete from public.members where workspace_id = ${a.workspaceId} and user_id = ${a.member.id}`;
      expect(await recipients(tx, a.projectId)).toEqual([a.owner.id]);
    });
  });

  it('each say which clock their quiet hours go by', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const zone = (as: Tx, name: string) => as`select public.set_alert_time_zone(${a.workspaceId}, ${name})`;
      await asUser(tx, a.member, (as) => zone(as, 'Europe/London'));
      const zones = await tx<{ role: string; time_zone: string | null }[]>`
        select role, time_zone from public.members where workspace_id = ${a.workspaceId} order by role`;
      expect(zones).toEqual([
        { role: 'owner', time_zone: null },
        { role: 'admin', time_zone: null },
        { role: 'member', time_zone: 'Europe/London' },
      ]);
      expect((await refusal(asUser(tx, a.member, (as) => zone(as, 'Mars/Phobos')))).hint).toBe('time_zone');
      const stranger = await createUser(tx, 'stranger');
      expect((await refusal(asUser(tx, stranger, (as) => zone(as, 'UTC')))).hint).toBe('not_member');
    });
  });
});

describe('muting a project (F7-05)', () => {
  it('leaves its alerts open and in the inbox, and sends none of what was still to go', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await fillAlert(tx, a);
      const notices = [
        await fillNotice(tx, id, { user: a.admin }, 'sent'),
        await fillNotice(tx, id, { user: a.owner }),
        await fillNotice(tx, id, { user: a.member }),
      ];
      // The worker is sending the last one at this moment, and it arrives.
      await tx`update public.alert_notices set claimed_at = now() where id = ${notices[2]!}`;
      await asUser(tx, a.owner, (as) => mute(as, a, true));
      expect(await Promise.all(notices.map((notice) => stateOf(tx, notice)))).toEqual([
        'sent',
        'cancelled',
        'due',
      ]);
      expect((await alert(tx, id)).closing).toBeNull();

      await asUser(tx, a.owner, (as) => mute(as, a, false));
      expect(await settings(tx, a.projectId)).toMatchObject({ muted_days: null, muted_by: null });
      expect(await actions(tx, a.workspaceId)).toEqual(['alerts.muted', 'alerts.unmuted']);
    });
  });
});

describe('turning a rule off (F7-07)', () => {
  it('closes what it has open in this project, and nothing else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const [other] = await tx<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language)
        values (${a.workspaceId}, 'Halvora Skincare', 'IN', 'en') returning id`;
      const rival = await fillAlert(tx, a);
      const notice = await fillNotice(tx, rival, { user: a.owner });
      const drop = await fillAlert(tx, a, { rule: 'sov_drop', key: 'sov_drop:all' });
      const elsewhere = await fillAlert(tx, { ...a, projectId: other!.id });
      const recovered = await fillAlert(tx, a, { key: 'new_rival:name:gone', closed: 'not_seen' });

      await asUser(tx, a.owner, (as) => setRule(as, a, 'new_rival', false));
      expect(await alert(tx, rival)).toEqual({ closing: 'rule_off', closed_by: a.owner.id });
      expect(await stateOf(tx, notice)).toBe('cancelled');
      expect((await alert(tx, drop)).closing).toBeNull();
      expect((await alert(tx, elsewhere)).closing).toBeNull();
      expect((await alert(tx, recovered)).closing).toBe('not_seen');
      await asUser(tx, a.owner, (as) => setRule(as, a, 'new_rival', true));
      expect((await alert(tx, rival)).closing).toBe('rule_off');
    });
  });
});

describe('what a person does closes the alert (F7-11, section 4.7)', () => {
  const closings = async (tx: Tx, ids: Readonly<Record<string, string>>) =>
    Object.fromEntries(
      await Promise.all(Object.entries(ids).map(async ([name, id]) => [name, (await alert(tx, id)).closing])),
    ) as Record<string, string | null>;
  const about = (tx: Tx, a: Agency, name: string) =>
    fillAlert(tx, a, { key: `new_rival:name:${name.toLowerCase()}`, facts: { name } });

  it('a rival added, by its name or by another it goes by', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const ids = {
        ledgerly: await about(tx, a, 'Ledgerly'),
        quillmark: await about(tx, a, 'Quillmark  Desk'),
        other: await about(tx, a, 'Loftwell'),
      };
      const notice = await fillNotice(tx, ids.ledgerly, { user: a.owner });
      await asUser(tx, a.member, (as) => as`select public.add_rival(${a.projectId}, 'ledgerly')`);
      await asUser(
        tx,
        a.member,
        (as) => as`
          select public.add_rival(${a.projectId}, 'Quillmark', null,
                                  ${as.json([{ alias: 'Quillmark Desk', script: 'latin' }])})`,
      );
      expect(await closings(tx, ids)).toEqual({
        ledgerly: 'rival_added',
        quillmark: 'rival_added',
        other: null,
      });
      expect((await alert(tx, ids.ledgerly)).closed_by).toBe(a.member.id);
      expect(await stateOf(tx, notice)).toBe('cancelled');
    });
  });

  it('a name made another name of a tracked brand, or one of its products', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const ids = { alias: await about(tx, a, 'Pipe-Loop'), product: await about(tx, a, 'Corvana Desk') };
      await tx`update public.brands set created_at = now() - interval '1 day' where project_id = ${a.projectId}`;
      await asUser(tx, a.member, async (as) => {
        await as`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
                 values (${a.workspaceId}, ${a.rivalBrandId}, 'Pipe-Loop', 'latin')`;
        await as`insert into public.brands (workspace_id, project_id, name, role, parent_brand_id)
                 values (${a.workspaceId}, ${a.projectId}, 'Corvana Desk', 'client', ${a.clientBrandId})`;
      });
      expect(await closings(tx, ids)).toEqual({ alias: 'alias_added', product: 'alias_added' });
    });
  });

  it('a name ignored here, or by the founders for everybody', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const b = await agency(tx);
      const here = await about(tx, a, 'SaaSReviewHub');
      const there = await about(tx, b, 'SaaSReviewHub');
      const everywhere = [await about(tx, a, 'Cart Kings'), await about(tx, b, 'cart kings')];
      await asUser(
        tx,
        a.member,
        (as) => as`insert into public.ignored_names (workspace_id, project_id, name, reason)
                   values (${a.workspaceId}, ${a.projectId}, 'saasreviewhub', 'not_a_brand')`,
      );
      expect(await closings(tx, { here, there })).toEqual({ here: 'name_ignored', there: null });
      await tx`insert into public.global_ignored_names (name, kind) values ('Cart Kings', 'marketplace')`;
      for (const id of everywhere) expect((await alert(tx, id)).closing).toBe('name_ignored');
    });
  });

  it('the line of the facts sheet changed or removed, and no other', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const lines = await asUser(
        tx,
        a.owner,
        (as) => as<{ id: string }[]>`
          insert into public.facts (workspace_id, project_id, field, value) values
            (${a.workspaceId}, ${a.projectId}, 'price', 'Starter: ₹799 a month'),
            (${a.workspaceId}, ${a.projectId}, 'price', 'Growth: ₹1,499 a month'),
            (${a.workspaceId}, ${a.projectId}, 'founding_year', '2019')
          returning id`,
      );
      const against = (key: string, ...sheet: { id: string }[]) =>
        fillAlert(tx, a, { rule: 'wrong_fact', key, facts: { sheet } });
      const ids = {
        starter: await against('wrong_fact:chatgpt:price:599', lines[0]!),
        either: await against('wrong_fact:gemini:price:999', lines[0]!, lines[1]!),
        year: await against('wrong_fact:chatgpt:founding_year:2015', lines[2]!),
        growth: await against('wrong_fact:chatgpt:price:1999', lines[1]!),
      };
      // Saving a line as it was says nothing new.
      await asUser(
        tx,
        a.member,
        (as) => as`update public.facts set value = value where id = ${lines[0]!.id}`,
      );
      expect(await closings(tx, ids)).toEqual({ starter: null, either: null, year: null, growth: null });
      await asUser(
        tx,
        a.member,
        (as) => as`update public.facts set value = 'Starter: ₹599 a month' where id = ${lines[0]!.id}`,
      );
      await asUser(tx, a.member, (as) => as`delete from public.facts where id = ${lines[2]!.id}`);
      expect(await closings(tx, ids)).toEqual({
        starter: 'facts_updated',
        either: 'facts_updated',
        year: 'facts_updated',
        growth: null,
      });
    });
  });

  it('and nothing stands in the way of deleting a project with alerts open', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const [line] = await tx<{ id: string }[]>`
        select id from public.facts where project_id = ${a.projectId}`;
      const id = await fillAlert(tx, a, {
        rule: 'wrong_fact',
        key: 'wrong_fact:chatgpt:price:599',
        facts: { sheet: [line] },
        told: '2026-12-02',
      });
      await fillNotice(tx, id, { user: a.owner });
      await tx`delete from public.projects where id = ${a.projectId}`;
      const left = await tx`select 1 from public.alerts where workspace_id = ${a.workspaceId}`;
      expect(left).toHaveLength(0);
    });
  });
});

describe('an alert, one row for as long as it is the same (F7-05)', () => {
  it('is open once, and has a row of its own when it comes back later', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const first = await fillAlert(tx, a);
      await expect(tx.savepoint(async (sp) => fillAlert(sp, a))).rejects.toThrow(/alerts_open_key/);
      await tx`update public.alerts set closed_at = now(), closing = 'not_seen' where id = ${first}`;
      expect(await fillAlert(tx, a)).not.toBe(first);
    });
  });

  it('is the whole agency’s when an engine changed, and closed from the start', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const note = { rule: 'engine_changed', key: 'engine_changed:gemini', facts: {} } as const;
      const agencys = { workspaceId: a.workspaceId, projectId: null };
      await fillAlert(tx, agencys, { ...note, closed: 'note' });
      for (const [project, over] of [
        [agencys, note],
        [a, { ...note, closed: 'note' }],
        [agencys, { closed: 'not_seen' }],
      ] as const)
        await expect(tx.savepoint(async (sp) => fillAlert(sp, project, over))).rejects.toThrow(
          /alerts_engine_note/,
        );
    });
  });

  it('waits once for each place', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await fillAlert(tx, a, { told: '2026-12-02' });
      await fillNotice(tx, id, { user: a.owner }, 'sent');
      await fillNotice(tx, id, { user: a.owner });
      await fillNotice(tx, id, { channel: 'C0CORVANA' });
      await expect(tx.savepoint(async (sp) => fillNotice(sp, id, { user: a.owner }))).rejects.toThrow(
        /alert_notices_email_due_key/,
      );
      await expect(tx.savepoint(async (sp) => fillNotice(sp, id, { channel: 'C0CORVANA' }))).rejects.toThrow(
        /alert_notices_slack_due_key/,
      );
    });
  });
});

describe('Slack (F7-06, SP-30)', () => {
  it('is connected, used and disconnected by the Owner and the Admins', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const box = (as: Tx) =>
        as<{ box: string | null }[]>`select public.slack_token_box(${a.workspaceId}) as box`;
      const remove = (as: Tx) =>
        as<{ box: string | null }[]>`select public.remove_slack_connection(${a.workspaceId}) as box`;
      expect((await asUser(tx, a.owner, box))[0]?.box).toBeNull();
      const attempts: ((as: Tx) => Promise<unknown>)[] = [
        (as) => connectSlack(as, a.workspaceId),
        box,
        remove,
      ];
      for (const attempt of attempts)
        expect((await refusal(asUser(tx, a.member, attempt))).hint).toBe('not_admin');
      expect(await asUser(tx, a.admin, (as) => connectSlack(as, a.workspaceId))).toBeNull();
      expect((await asUser(tx, a.owner, box))[0]?.box).toBe('v1.a-box-for-a-token');

      // Everybody sees that it is there, and nobody the token.
      const seen = await asUser(
        tx,
        a.member,
        (as) => as`select team_name, connected_by, lost_at from public.slack_connections`,
      );
      expect(seen).toEqual([{ team_name: 'Northlight', connected_by: a.admin.id, lost_at: null }]);
      for (const who of [a.member, a.owner])
        await expect(
          asUser(tx, who, (as) => as`select token_box from public.slack_connections`),
        ).rejects.toThrow(DENIED);

      await asUser(tx, a.owner, (as) => channel(as, a, 'C0CORVANA', 'client-corvana'));
      // The token comes back to be given up in Slack, once.
      expect((await asUser(tx, a.owner, remove))[0]?.box).toBe('v1.a-box-for-a-token');
      expect((await asUser(tx, a.owner, remove))[0]?.box).toBeNull();
      expect((await settings(tx, a.projectId))?.channel).toBeNull();
      expect(
        await tx`select 1 from public.slack_connections where workspace_id = ${a.workspaceId}`,
      ).toHaveLength(0);
      expect(await actions(tx, a.workspaceId)).toEqual([
        'slack.connected',
        'alerts.channel_changed',
        'slack.disconnected',
      ]);
    });
  });

  it('keeps its channels when the same Slack is connected again, and leaves those of another', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.owner, async (as) => {
        await connectSlack(as, a.workspaceId);
        await channel(as, a, 'C0CORVANA', 'client-corvana');
      });
      // Slack took the token back, and the worker saw it.
      await tx`update public.alert_settings set slack_failure = 'token_revoked', slack_failed_at = now()
               where project_id = ${a.projectId}`;
      await tx`update public.slack_connections
               set token_box = null, lost_at = now(), lost_reason = 'token_revoked', told_at = now()
               where workspace_id = ${a.workspaceId}`;
      const hint = await refusal(asUser(tx, a.owner, (as) => channel(as, a, 'C0OTHER', 'other')));
      expect(hint.hint).toBe('slack_not_connected');

      const again = await asUser(tx, a.owner, (as) =>
        connectSlack(as, a.workspaceId, 'T0NORTHLIGHT', 'v1.a-second-box-for-it'),
      );
      expect(again).toBeNull();
      expect(await settings(tx, a.projectId)).toMatchObject({ channel: 'client-corvana', failure: null });
      const [connection] = await tx`
        select lost_at, lost_reason, told_at, token_box from public.slack_connections
        where workspace_id = ${a.workspaceId}`;
      expect(connection).toEqual({
        lost_at: null,
        lost_reason: null,
        told_at: null,
        token_box: 'v1.a-second-box-for-it',
      });

      // Another Slack: the old token comes back to be given up, and its channels mean nothing there.
      const before = await asUser(tx, a.owner, (as) =>
        connectSlack(as, a.workspaceId, 'T0ELSEWHERE', 'v1.a-box-from-elsewhere'),
      );
      expect(before).toBe('v1.a-second-box-for-it');
      expect((await settings(tx, a.projectId))?.channel).toBeNull();
    });
  });

  it('keeps a token that another workspace of ours still posts with', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const b = await agency(tx);
      const remove = (as: Tx, from: Agency) =>
        as<{ box: string | null }[]>`select public.remove_slack_connection(${from.workspaceId}) as box`.then(
          (rows) => rows[0]!.box,
        );
      for (const each of [a, b])
        await asUser(tx, each.owner, (as) => connectSlack(as, each.workspaceId, 'T0SHARED'));
      // Neither leaving for another Slack nor disconnecting may switch the other's alerts off.
      expect(
        await asUser(tx, a.owner, (as) =>
          connectSlack(as, a.workspaceId, 'T0ELSEWHERE', 'v1.a-box-from-elsewhere'),
        ),
      ).toBeNull();
      await asUser(tx, a.owner, (as) => connectSlack(as, a.workspaceId, 'T0SHARED'));
      expect(await asUser(tx, a.owner, (as) => remove(as, a))).toBeNull();
      expect(await asUser(tx, b.owner, (as) => remove(as, b))).toBe('v1.a-box-for-a-token');
    });
  });

  it('takes what waits along to the new channel, and posts nothing once it is off', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.owner, async (as) => {
        await connectSlack(as, a.workspaceId);
        await channel(as, a, 'C0CORVANA', 'client-corvana');
      });
      const id = await fillAlert(tx, a);
      const post = await fillNotice(tx, id, { channel: 'C0CORVANA' });
      const email = await fillNotice(tx, id, { user: a.owner });
      await asUser(tx, a.owner, (as) => channel(as, a, 'C0INTERNAL', 'alerts-internal'));
      const [moved] = await tx`
        select slack_channel_id, slack_channel_name, state from public.alert_notices where id = ${post}`;
      expect(moved).toEqual({
        slack_channel_id: 'C0INTERNAL',
        slack_channel_name: 'alerts-internal',
        state: 'due',
      });
      await asUser(tx, a.owner, (as) => channel(as, a, null, null));
      expect([await stateOf(tx, post), await stateOf(tx, email)]).toEqual(['cancelled', 'due']);
      expect((await settings(tx, a.projectId))?.channel).toBeNull();
    });
  });
});

describe('the founders’ switch (acceptance criterion 9)', () => {
  it('is off until they turn it on, and takes back what was to go when they turn it off', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await tx`delete from public.ops_flags where key = ${ALERTS_ON_FLAG}`;
      const founder = await createUser(tx, 'founder');
      await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
      const on = () =>
        asUser(tx, a.member, (as) => as<{ on: boolean }[]>`select public.client_alerts_on() as on`).then(
          (rows) => rows[0]!.on,
        );
      const set = (as: Tx, value: boolean) => as`select public.set_client_alerts(${value})`;
      expect(await on()).toBe(false);
      await expect(asUser(tx, a.owner, (as) => set(as, true))).rejects.toThrow(/Only the founders/);
      await asUser(tx, founder, (as) => set(as, true));
      expect(await on()).toBe(true);

      const id = await fillAlert(tx, a);
      const notice = await fillNotice(tx, id, { user: a.owner });
      await asUser(tx, founder, (as) => set(as, false));
      expect(await on()).toBe(false);
      expect(await stateOf(tx, notice)).toBe('cancelled');
      expect((await alert(tx, id)).closing).toBeNull();
    });
  });
});
