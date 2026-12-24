import { randomBytes } from 'node:crypto';
import {
  DEFAULT_VIEW_SECTIONS,
  PASSCODE_MAX,
  PASSCODE_MIN,
  REPORT_COMMENT_MAX,
  REPORT_COMMENT_PLACES,
  REPORT_MAX_RECIPIENTS,
  dueAt,
  periodHolding,
  utcDay,
} from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillPrompt,
  fillReport,
  fillReports,
  fillSources,
  fillWorkspace,
  inRolledBackTransaction,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// Step 13's rules in the database: who a report goes to and when, that a finished one never changes, and
// what someone without an account sees through a link (F6-01, F6-06, F6-10 to F6-12, F6-14, SP-05).
// Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;
const token = () => randomBytes(32).toString('base64url');

async function agency(tx: Tx, name = 'priya', plan: string | null = 'growth') {
  const user = await createUser(tx, name, { confirmed: true });
  const ws = await createWorkspace(tx, user, 'agency', 'Northlight Digital', plan);
  const { projectId } = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, workspaceId: ws.id, projectId };
}
type Agency = Awaited<ReturnType<typeof agency>>;

const add = (
  as: Tx,
  a: Pick<Agency, 'projectId'>,
  email: string,
  { name, note, zone = 'Asia/Kolkata' }: Partial<Record<'name' | 'note' | 'zone', string>> = {},
) =>
  as<{ id: string }[]>`
    select public.add_report_recipient(${a.projectId}, ${email}, ${name ?? null}, ${note ?? null}, ${zone}) as id`.then(
    (rows) => rows[0]!.id,
  );

const schedule = (
  as: Tx,
  a: Pick<Agency, 'projectId'>,
  kind: string,
  on: string,
  { enabled = true, hold = true } = {},
) => as`select public.set_report_schedule(${a.projectId}, ${kind}, ${enabled}, ${on}, ${hold})`;

const recipients = (tx: Tx, a: Pick<Agency, 'projectId'>) =>
  tx<{ email: string; paused: string | null; removed: boolean }[]>`
    select email, paused, removed_at is not null as removed from public.report_recipients
    where project_id = ${a.projectId} order by email`;

const emails = (tx: Tx, reportId: string) =>
  tx<{ email: string; round: number; state: string; due_at: Date }[]>`
    select email, round, state, due_at from public.report_deliveries
    where report_id = ${reportId} order by round, email`;

const report = (tx: Tx, id: string) =>
  tx<Record<string, unknown>[]>`select * from public.client_reports where id = ${id}`.then(
    (rows) => rows[0]!,
  );

const actions = (tx: Tx, a: Pick<Agency, 'workspaceId'>) =>
  tx<{ action: string }[]>`
    select action from public.audit_log
    where workspace_id = ${a.workspaceId} and (action like 'report.%' or action like 'view.%') order by id`.then(
    (rows) => rows.map((row) => row.action),
  );

const archive = (tx: Tx, a: Agency) =>
  tx`update public.projects set status = 'archived' where id = ${a.projectId}`;
const close = (tx: Tx, a: Agency) =>
  tx`update public.workspaces
     set status = 'deletion_scheduled', deletion_requested_at = now(),
         deletion_scheduled_for = now() + interval '30 days'
     where id = ${a.workspaceId}`;
const endPlan = (tx: Tx, a: Agency) =>
  tx`update public.workspaces
     set plan_id = 'pilot', plan_started_at = now() - interval '31 days', plan_ends_at = now() - interval '1 day'
     where id = ${a.workspaceId}`;

describe('when reports go out (F6-06)', () => {
  it('keeps one schedule for each kind of report, on the days that kind has', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.user, (as) => schedule(as, a, 'monthly', 'first_of_month'));
      await asUser(tx, a.user, (as) => schedule(as, a, 'weekly', 'friday', { hold: false }));
      expect(
        await asUser(
          tx,
          a.user,
          (as) => as`select kind, enabled, send_on, hold from public.report_schedules order by kind`,
        ),
      ).toEqual([
        { kind: 'monthly', enabled: true, send_on: 'first_of_month', hold: true },
        { kind: 'weekly', enabled: true, send_on: 'friday', hold: false },
      ]);
      for (const [kind, on] of [
        ['monthly', 'monday'],
        ['weekly', 'first_of_month'],
        ['yearly', 'monday'],
        ['weekly', 'sunday'],
      ] as const)
        expect((await refusal(asUser(tx, a.user, (as) => schedule(as, a, kind, on)))).hint).toBe(
          'report_schedule',
        );
      expect(await actions(tx, a)).toEqual(['report.schedule_changed', 'report.schedule_changed']);
    });
  });

  it('counts from when it was turned on or its day changed, so nothing already past is sent', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const since = async () => {
        const [row] = await tx<{ fresh: boolean }[]>`
          select since = now() as fresh from public.report_schedules where project_id = ${a.projectId}`;
        await tx`update public.report_schedules set since = now() - interval '9 days'
                 where project_id = ${a.projectId}`;
        return row!.fresh;
      };
      const set = (on: string, options = {}) =>
        asUser(tx, a.user, (as) => schedule(as, a, 'weekly', on, options));
      await set('monday');
      expect(await since()).toBe(true);
      await set('monday', { hold: false });
      expect(await since()).toBe(false);
      await set('friday');
      expect(await since()).toBe(true);
      await set('friday', { enabled: false });
      expect(await since()).toBe(false);
      await set('friday');
      expect(await since()).toBe(true);
    });
  });

  it('turns on only while a plan tracks; turning off is always possible (S07-04)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.user, (as) => schedule(as, a, 'monthly', 'first_of_month'));
      const on = () => refusal(asUser(tx, a.user, (as) => schedule(as, a, 'weekly', 'monday')));
      await tx.savepoint(async (sp) => {
        await endPlan(sp, a);
        expect((await on()).hint).toBe('plan_ended');
        await asUser(sp, a.user, (as) => schedule(as, a, 'monthly', 'first_of_month', { enabled: false }));
      });
      await tx`update public.workspaces set plan_id = 'free', plan_started_at = now(), plan_ends_at = null
               where id = ${a.workspaceId}`;
      expect((await on()).hint).toBe('no_reports');
      await archive(tx, a);
      expect((await on()).hint).toBe('project_closed');
    });
  });
});

describe('who gets them (F6-06, F6-14)', () => {
  it('takes an address with a name, a note and a time zone, as people type them', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await asUser(tx, a.user, (as) =>
        add(as, a, ' Meera@Corvana.Example ', { name: '  Meera   Kulkarni ', note: 'Head of marketing' }),
      );
      const read = () =>
        asUser(
          tx,
          a.user,
          (as) => as`select id, email, name, note, time_zone, paused from public.report_recipients`,
        );
      expect(await read()).toEqual([
        {
          id,
          email: 'meera@corvana.example',
          name: 'Meera Kulkarni',
          note: 'Head of marketing',
          time_zone: 'Asia/Kolkata',
          paused: null,
        },
      ]);
      await asUser(
        tx,
        a.user,
        (as) => as`select public.update_report_recipient(${id}, 'Meera', '', 'Europe/London')`,
      );
      expect(await read()).toMatchObject([{ name: 'Meera', note: null, time_zone: 'Europe/London' }]);
      // The token that would stop her emails is the worker's alone.
      await expect(
        asUser(tx, a.user, (as) => as`select unsubscribe_token from public.report_recipients`),
      ).rejects.toThrow(DENIED);
      const [row] = await tx<{ unsubscribe_token: string }[]>`
        select unsubscribe_token from public.report_recipients where id = ${id}`;
      expect(row!.unsubscribe_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });
  });

  it('knows every region’s time zone', async () => {
    const [zones] = await sql<{ all: number; known: number }[]>`
      select count(*)::int as all, count(private.region_time_zone(z.name))::int as known
      from pg_catalog.pg_timezone_names z
      where z.name = 'UTC'
        or split_part(z.name, '/', 1) in ('Africa', 'America', 'Antarctica', 'Arctic', 'Asia', 'Atlantic',
                                          'Australia', 'Europe', 'Indian', 'Pacific')`;
    expect(zones!.all).toBeGreaterThan(300);
    expect(zones!.known).toBe(zones!.all);
  });

  it('refuses what it could not send to, and says why', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const why = (email: string, options = {}) =>
        refusal(asUser(tx, a.user, (as) => add(as, a, email, options))).then((refused) => refused.hint);
      for (const email of [
        '',
        'meera',
        'meera@corvana',
        'me era@corvana.example',
        `${'m'.repeat(250)}@x.example`,
      ])
        expect(await why(email), email).toBe('recipient_email');
      for (const zone of ['IST', 'EST5EDT', 'GMT+5', 'Asia/Atlantis', 'Asia/Foo3', 'Etc/GMT-5', ''])
        expect(await why('meera@corvana.example', { zone }), zone).toBe('time_zone');
      expect(await why('meera@corvana.example', { name: 'M'.repeat(81) })).toBe('recipient_name');
      expect(await why('meera@corvana.example', { note: 'M'.repeat(121) })).toBe('recipient_note');

      await asUser(tx, a.user, (as) => add(as, a, 'meera@corvana.example'));
      expect(await why('MEERA@corvana.example')).toBe('recipient_exists');
      for (let n = 1; n < REPORT_MAX_RECIPIENTS; n += 1)
        await asUser(tx, a.user, (as) => add(as, a, `reader${n}@corvana.example`));
      const full = await refusal(asUser(tx, a.user, (as) => add(as, a, 'one.more@corvana.example')));
      expect(full).toMatchObject({ hint: 'recipients_full', detail: { limit: REPORT_MAX_RECIPIENTS } });
    });
  });

  it('forgets a removed address, and cancels what was still to go to it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { reportId, recipientId } = await fillReports(tx, a.user, a);
      expect(await emails(tx, reportId)).toMatchObject([{ email: 'meera@corvana.example', state: 'due' }]);
      await asUser(tx, a.user, (as) => as`select public.remove_report_recipient(${recipientId})`);
      expect(await recipients(tx, a)).toEqual([]);
      // The archive still says who the report was for.
      expect(await emails(tx, reportId)).toMatchObject([
        { email: 'meera@corvana.example', state: 'cancelled' },
      ]);
      const gone = await refusal(
        asUser(tx, a.user, (as) => as`select public.remove_report_recipient(${recipientId})`),
      );
      expect(gone.hint).toBe('not_member');
    });
  });

  it('keeps a bounced address paused in every project until someone tries it again', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const [second] = await asUser(
        tx,
        a.user,
        (as) => as<{ id: string }[]>`
          insert into public.projects (workspace_id, brand_name, market, language)
          values (${a.workspaceId}, 'Kestrel Coffee', 'UK', 'en') returning id`,
      );
      const b = { ...a, projectId: second!.id };
      const id = await asUser(tx, a.user, (as) => add(as, a, 'meera@corvana.example'));
      // The worker's mark after a bounce.
      await tx`update public.report_recipients
               set paused = 'bounced', paused_at = now(), paused_note = 'No such mailbox', told_at = now()
               where id = ${id}`;

      const other = await asUser(tx, a.user, (as) => add(as, b, 'meera@corvana.example'));
      expect(await recipients(tx, b)).toMatchObject([{ paused: 'bounced' }]);
      // Taking it off the list and adding it again does not undo it.
      await asUser(tx, a.user, (as) => as`select public.remove_report_recipient(${id})`);
      expect(await recipients(tx, a)).toEqual([
        { email: 'meera@corvana.example', paused: 'bounced', removed: true },
      ]);
      expect(await asUser(tx, a.user, (as) => add(as, a, 'meera@corvana.example', { name: 'Meera' }))).toBe(
        id,
      );
      expect(await recipients(tx, a)).toEqual([
        { email: 'meera@corvana.example', paused: 'bounced', removed: false },
      ]);

      await asUser(tx, a.user, (as) => as`select public.resume_report_recipient(${other})`);
      for (const project of [a, b]) expect(await recipients(tx, project)).toMatchObject([{ paused: null }]);
      expect(await actions(tx, a)).toContain('report.recipient_resumed');
    });
  });

  it('lets nobody but the reader undo a complaint or an unsubscription', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await asUser(tx, a.user, (as) => add(as, a, 'meera@corvana.example'));
      for (const paused of ['complained', 'unsubscribed']) {
        await tx`update public.report_recipients set paused = ${paused}, paused_at = now() where id = ${id}`;
        const refused = await refusal(
          asUser(tx, a.user, (as) => as`select public.resume_report_recipient(${id})`),
        );
        expect(refused.hint, paused).toBe('recipient_paused');
      }
    });
  });
});

describe('unsubscribing (F6-14)', () => {
  const page = (as: Tx, t: string | null) =>
    as<{ page: Record<string, unknown> | null }[]>`select public.report_emails(${t}) as page`.then(
      (rows) => rows[0]?.page ?? null,
    );
  const set = (as: Tx, t: string | null, on: boolean) => as`select public.set_report_emails(${t}, ${on})`;

  it('stops a reader’s emails with the link in one of them, and starts them again only by it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { reportId, recipientId } = await fillReports(tx, a.user, a);
      const [{ unsubscribe_token: hers }] = (await tx`
        select unsubscribe_token from public.report_recipients where id = ${recipientId}`) as unknown as [
        { unsubscribe_token: string },
      ];
      expect(await asAnon(tx, (as) => page(as, hers))).toMatchObject({
        on: true,
        project: 'Corvana CRM',
        agency: { name: 'Northlight Digital', contact: a.user.email },
      });

      await asAnon(tx, (as) => set(as, hers, false));
      expect(await asAnon(tx, (as) => page(as, hers))).toMatchObject({ on: false, can_resume: true });
      expect(await emails(tx, reportId)).toMatchObject([{ state: 'cancelled' }]);
      // The agency sees who, and cannot add the address back past it.
      expect(await asUser(tx, a.user, (as) => recipients(as, a))).toMatchObject([{ paused: 'unsubscribed' }]);
      const again = await refusal(asUser(tx, a.user, (as) => add(as, a, 'meera@corvana.example')));
      expect(again.hint).toBe('recipient_exists');

      await asAnon(tx, (as) => set(as, hers, true));
      expect(await recipients(tx, a)).toMatchObject([{ paused: null }]);
      // It works for a client that has left, too.
      await archive(tx, a);
      await asAnon(tx, (as) => set(as, hers, false));
      expect(await recipients(tx, a)).toMatchObject([{ paused: 'unsubscribed' }]);
    });
  });

  it('knows nothing of a token nobody was sent, and leaves a bounce or a complaint as it is', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { recipientId } = await fillReports(tx, a.user, a);
      const [{ unsubscribe_token: hers }] = (await tx`
        select unsubscribe_token from public.report_recipients where id = ${recipientId}`) as unknown as [
        { unsubscribe_token: string },
      ];
      for (const wrong of [token(), hers.slice(1), `${hers}=`, '', null]) {
        expect(await asAnon(tx, (as) => page(as, wrong))).toBeNull();
        await asAnon(tx, (as) => set(as, wrong, false));
      }
      expect(await recipients(tx, a)).toMatchObject([{ paused: null }]);
      for (const paused of ['bounced', 'complained']) {
        await tx`update public.report_recipients set paused = ${paused}, paused_at = now()
                 where id = ${recipientId}`;
        await asAnon(tx, (as) => set(as, hers, true));
        await asAnon(tx, (as) => set(as, hers, false));
        expect(await recipients(tx, a), paused).toMatchObject([{ paused }]);
      }
    });
  });
});

describe('asking for a report (F6-07)', () => {
  const month = periodHolding('monthly', utcDay(new Date()));
  const week = periodHolding('weekly', utcDay(new Date()));
  const ask = (as: Tx, a: Agency, kind: string, from: string | null) =>
    as<{ id: string }[]>`select public.request_report(${a.projectId}, ${kind}, ${from}) as id`.then(
      (rows) => rows[0]!.id,
    );

  it('files the month or the week for the worker, to be held for approval', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      for (const period of [month, week]) {
        const id = await asUser(tx, a.user, (as) => ask(as, a, period.kind, period.from));
        const [row] = await tx`
          select kind, period_from::text, period_to::text, trigger, send_on, hold, state, requested_by, report
          from public.client_reports where id = ${id}`;
        expect(row).toEqual({
          kind: period.kind,
          period_from: period.from,
          period_to: period.to,
          trigger: 'person',
          send_on: null,
          hold: true,
          state: 'preparing',
          requested_by: a.user.id,
          report: null,
        });
      }
    });
  });

  it('makes a draft of the same period afresh, and leaves one that went out alone', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const draft = await fillReport(tx, a, { from: month.from, sendOn: '2031-01-01' });
      expect(await asUser(tx, a.user, (as) => ask(as, a, 'monthly', month.from))).toBe(draft.reportId);
      // The schedule still sends it on its day; only now somebody looks at it first.
      expect(await report(tx, draft.reportId)).toMatchObject({
        state: 'preparing',
        trigger: 'schedule',
        hold: true,
        report: null,
        branding: null,
        made_at: null,
      });
      await tx`update public.client_reports
               set state = 'held', made_at = now(), report = '{"version": 1}', branding = '{}'
               where id = ${draft.reportId}`;
      await asUser(tx, a.user, (as) => as`select public.approve_report(${draft.reportId})`);
      const next = await asUser(tx, a.user, (as) => ask(as, a, 'monthly', month.from));
      expect(next).not.toBe(draft.reportId);
      expect(await report(tx, draft.reportId)).toMatchObject({ state: 'released', report: { version: 1 } });
    });
  });

  it('refuses a period that is none, a paused client, an ended plan and a flood', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const why = (kind: string, from: string | null) =>
        refusal(asUser(tx, a.user, (as) => ask(as, a, kind, from))).then((refused) => refused.hint);
      for (const [kind, from] of [
        ['monthly', `${month.from.slice(0, 8)}02`],
        ['monthly', month.to],
        ['weekly', week.to],
        ['weekly', utcDay(new Date(Date.parse(week.from) + 86_400_000))],
        ['weekly', '2019-12-30'],
        ['yearly', month.from],
        ['monthly', null],
      ] as const)
        expect(await why(kind, from), `${kind} ${from}`).toBe('report_period');

      await tx`update public.projects set status = 'paused' where id = ${a.projectId}`;
      expect(await why('monthly', month.from)).toBe('project_paused');
      await tx`update public.projects set status = 'active' where id = ${a.projectId}`;
      await tx.savepoint(async (sp) => {
        await endPlan(sp, a);
        expect(await why('monthly', month.from)).toBe('plan_ended');
        await sp`update public.workspaces set plan_id = 'growth', plan_ends_at = null where id = ${a.workspaceId}`;
      });
      for (let n = 0; n < 30; n += 1) await asUser(tx, a.user, (as) => ask(as, a, 'monthly', month.from));
      expect(await why('weekly', week.from)).toBe('report_rate');
    });
  });
});

describe('approving and sending (F6-06, F6-10, F6-11)', () => {
  const approve = (tx: Tx, user: TestUser, id: string) =>
    asUser(tx, user, (as) => as`select public.approve_report(${id})`);

  it.each([
    ['2031-01-01', 'a winter day'],
    ['2031-03-09', 'the day clocks change in New York'],
    ['2031-03-30', 'the day clocks change in London'],
    ['2031-11-03', 'the day after they change back'],
  ])('sends at 9:00 on each reader’s own clock: %s, %s', async (day) => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const zones = [
        'Asia/Kolkata',
        'America/New_York',
        'Europe/London',
        'Pacific/Auckland',
        'America/St_Johns',
        'UTC',
      ];
      for (const [n, zone] of zones.entries())
        await asUser(tx, a.user, (as) => add(as, a, `reader${n}@corvana.example`, { zone }));
      const { reportId } = await fillReport(tx, a, { sendOn: day });
      await approve(tx, a.user, reportId);
      expect((await emails(tx, reportId)).map((email) => email.due_at.toISOString())).toEqual(
        zones.map((zone) => dueAt(day, zone).toISOString()),
      );
    });
  });

  it('sends at once what is approved late or asked for by a person; a monthly PDF is printed first', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      await asUser(tx, a.user, (as) => add(as, a, 'meera@corvana.example'));
      const [{ now }] = (await tx`select now() as now`) as unknown as [{ now: Date }];
      for (const [kind, sendOn, pdf] of [
        ['monthly', '2020-01-01', 'pending'],
        ['weekly', undefined, 'none'],
      ] as const) {
        const { reportId } = await fillReport(tx, a, {
          kind,
          from: kind === 'monthly' ? '2026-10-01' : '2026-11-02',
          sendOn,
        });
        await approve(tx, a.user, reportId);
        expect((await emails(tx, reportId))[0]!.due_at).toEqual(now);
        expect(await report(tx, reportId)).toMatchObject({
          state: 'released',
          released_by: a.user.id,
          pdf_state: pdf,
        });
        // Two people pressing it: one sending.
        await approve(tx, a.user, reportId);
        expect(await emails(tx, reportId)).toHaveLength(1);
      }
    });
  });

  it('leaves out the paused, and lets out a report nobody is on the list for', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await asUser(tx, a.user, (as) => add(as, a, 'meera@corvana.example'));
      await tx`update public.report_recipients set paused = 'bounced', paused_at = now() where id = ${id}`;
      const { reportId } = await fillReport(tx, a);
      await approve(tx, a.user, reportId);
      expect(await emails(tx, reportId)).toEqual([]);
      expect(await report(tx, reportId)).toMatchObject({ state: 'released' });
      const again = await refusal(asUser(tx, a.user, (as) => as`select public.resend_report(${reportId})`));
      expect(again.hint).toBe('no_recipients');
    });
  });

  it('sends a report again to the list as it is now, five times a day at most', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { reportId } = await fillReports(tx, a.user, a);
      const resend = () => asUser(tx, a.user, (as) => as`select public.resend_report(${reportId}) as sent`);
      await asUser(tx, a.user, (as) => add(as, a, 'aditya@corvana.example', { zone: 'Pacific/Auckland' }));
      expect(await resend()).toEqual([{ sent: 2 }]);
      expect(await emails(tx, reportId)).toMatchObject([
        { email: 'meera@corvana.example', round: 1 },
        { email: 'aditya@corvana.example', round: 2 },
        { email: 'meera@corvana.example', round: 2 },
      ]);
      for (let n = 0; n < 4; n += 1) await resend();
      expect((await refusal(resend())).hint).toBe('report_resend_rate');
    });
  });

  it('drops a draft the agency decides against, but not a report that went out', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const discard = (id: string) => asUser(tx, a.user, (as) => as`select public.discard_report(${id})`);
      const draft = await fillReport(tx, a, { sendOn: '2026-12-01' });
      await discard(draft.reportId);
      expect(await report(tx, draft.reportId)).toMatchObject({ state: 'discarded' });
      expect((await refusal(approve(tx, a.user, draft.reportId))).hint).toBe('report_not_ready');
      // Its schedule has had its turn: only a person asks for that month again.
      await expect(tx.savepoint((sp) => fillReport(sp, a, { sendOn: '2026-12-01' }))).rejects.toThrow(
        /client_reports_scheduled_key/,
      );
      const { reportId } = await fillReport(tx, a);
      await approve(tx, a.user, reportId);
      expect((await refusal(discard(reportId))).hint).toBe('report_sent');
    });
  });
});

describe('a finished report never changes (SP-27, F6-14)', () => {
  const comment = (tx: Tx, a: Agency, id: string, place: string, words: string | null) =>
    asUser(tx, a.user, (as) => as`select public.comment_report(${id}, ${place}, ${words})`);

  it('takes the agency’s words beside a number, never into it, and prints the PDF again', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { reportId } = await fillReports(tx, a.user, a);
      const before = await report(tx, reportId);
      await tx`update public.client_reports set pdf_state = 'ready', pdf_key = 'reports/clients/x.pdf', pdf_bytes = 9
               where id = ${reportId}`;
      for (const place of REPORT_COMMENT_PLACES) await comment(tx, a, reportId, place, ` About  ${place} `);
      const after = await report(tx, reportId);
      expect(after.comments).toEqual(
        Object.fromEntries(REPORT_COMMENT_PLACES.map((place) => [place, `About ${place}`])),
      );
      expect(after).toMatchObject({
        report: before.report,
        branding: before.branding,
        made_at: before.made_at,
        pdf_state: 'pending',
        // Where the last one is, so that deleting the project still deletes it.
        pdf_key: 'reports/clients/x.pdf',
      });
      await comment(tx, a, reportId, 'mention_rate', '  ');
      expect((await report(tx, reportId)).comments).not.toHaveProperty('mention_rate');

      expect((await refusal(comment(tx, a, reportId, 'headline', 'x'))).hint).toBe('report_place');
      const long = await refusal(comment(tx, a, reportId, 'report', 'x'.repeat(REPORT_COMMENT_MAX + 1)));
      expect(long).toMatchObject({ hint: 'report_comment', detail: { limit: REPORT_COMMENT_MAX } });
      await comment(tx, a, reportId, 'report', 'x'.repeat(REPORT_COMMENT_MAX));
    });
  });

  it('gives nobody signed in a way to write its numbers, its emails or its links', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { reportId } = await fillReports(tx, a.user, a);
      const writes: ((as: Tx) => Promise<unknown>)[] = [
        (as) => as`update public.client_reports set report = '{}' where id = ${reportId}`,
        (as) => as`update public.client_reports set comments = '{}' where id = ${reportId}`,
        (as) => as`delete from public.client_reports where id = ${reportId}`,
        (as) => as`update public.report_deliveries set opens = 99`,
        (as) => as`update public.report_recipients set paused = null`,
        (as) => as`update public.client_links set revoked_at = null`,
        (as) => as`select private.release_report(${reportId}, null)`,
        (as) => as`select claimed_at from public.client_reports`,
        (as) => as`select pdf_key from public.client_reports`,
        (as) => as`select passcode_hash from public.client_links`,
        (as) => as`select token_hash from public.client_links`,
      ];
      for (const write of writes)
        await expect(asUser(tx, a.user, write), write.toString()).rejects.toThrow(DENIED);
    });
  });
});

describe('a report by its link (F6-10, F6-12)', () => {
  const shared = (as: Tx, t: string | null) =>
    as<{ shared: Record<string, unknown> | null }[]>`select public.shared_report(${t}) as shared`.then(
      (rows) => rows[0]?.shared ?? null,
    );
  const views = (tx: Tx, linkId: string) =>
    tx<{ views: number; seen: boolean }[]>`
      select views, last_viewed_at is not null as seen from public.client_links where id = ${linkId}`.then(
      (rows) => rows[0]!,
    );

  it('is nobody’s but the agency’s until it is released', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const bob = await agency(tx, 'bob');
      const draft = await fillReport(tx, a, { sendOn: '2026-12-01' });
      expect(await asUser(tx, a.user, (as) => shared(as, draft.token))).toMatchObject({
        state: 'live',
        draft: true,
        released_at: null,
      });
      expect(await asAnon(tx, (as) => shared(as, draft.token))).toBeNull();
      expect(await asUser(tx, bob.user, (as) => shared(as, draft.token))).toBeNull();
      await asAnon(tx, (as) => as`select public.count_link_view(${draft.token})`);

      await asUser(tx, a.user, (as) => as`select public.approve_report(${draft.reportId})`);
      await asUser(
        tx,
        a.user,
        (as) => as`select public.comment_report(${draft.reportId}, 'report', 'A quiet month.')`,
      );
      expect(await asAnon(tx, (as) => shared(as, draft.token))).toEqual({
        state: 'live',
        path: 'northlight-digital',
        draft: false,
        send_on: '2026-12-01',
        released_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string,
        report: { version: 1, evidence: [] },
        branding: { owner: 'agency', name: 'Northlight Digital' },
        comments: { report: 'A quiet month.' },
        pdf: 'pending',
      });
      expect(await views(tx, draft.linkId)).toEqual({ views: 0, seen: false });
      for (const wrong of [token(), draft.token.slice(1), `${draft.token}=`, '', null])
        expect(await asAnon(tx, (as) => shared(as, wrong))).toBeNull();
    });
  });

  it('counts the people who open it, the agency’s own left out', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const bob = await agency(tx, 'bob');
      const { linkId, token: t } = await fillReports(tx, a.user, a);
      const look = (as: Tx) => as`select public.count_link_view(${t})`;
      await asUser(tx, a.user, look);
      expect(await views(tx, linkId)).toEqual({ views: 0, seen: false });
      await asAnon(tx, look);
      await asUser(tx, bob.user, look);
      expect(await views(tx, linkId)).toEqual({ views: 2, seen: true });
      await archive(tx, a);
      await asAnon(tx, look);
      expect(await views(tx, linkId)).toMatchObject({ views: 2 });
    });
  });

  it('stops when the project is archived or the agency leaves, and says how to reach the agency', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { token: t } = await fillReports(tx, a.user, a);
      const read = () => asAnon(tx, (as) => shared(as, t));
      await archive(tx, a);
      expect(await read()).toEqual({
        state: 'stopped',
        path: 'northlight-digital',
        agency: { name: 'Northlight Digital', white_label: true, branding: null, contact: a.user.email },
      });
      await tx`update public.projects set status = 'active' where id = ${a.projectId}`;
      expect(await read()).toMatchObject({ state: 'live' });

      await asUser(
        tx,
        a.user,
        (
          as,
        ) => as`insert into public.workspace_branding (workspace_id, display_name, accent, reply_to, sender_name)
                   values (${a.workspaceId}, 'Northlight', '#3a49b8', ' Hello@Northlight.example ', ' Northlight  Digital ')`,
      );
      await close(tx, a);
      const stopped = await read();
      expect(stopped).toMatchObject({
        state: 'stopped',
        agency: {
          branding: { display_name: 'Northlight', accent: '#3a49b8' },
          contact: 'hello@northlight.example',
        },
      });
      expect(JSON.stringify(stopped)).not.toMatch(/version|sender_name|CiteQuotient/i);
    });
  });

  it('keeps working once a trial or pilot is over: the archive stays (S07-04)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { token: t } = await fillReports(tx, a.user, a);
      await endPlan(tx, a);
      await tx`update public.projects set status = 'paused' where id = ${a.projectId}`;
      expect(await asAnon(tx, (as) => shared(as, t))).toMatchObject({ state: 'live' });
    });
  });
});

describe('the live view’s link (F6-12)', () => {
  interface View {
    readonly id: string;
    readonly token: string;
    readonly sections: string[];
    readonly has_passcode: boolean;
    readonly revoked: boolean;
  }
  const views = (tx: Tx, a: Agency) =>
    tx<View[]>`
      select id, token, to_json(sections) as sections, has_passcode, revoked_at is not null as revoked
      from public.client_links where project_id = ${a.projectId} and kind = 'view' order by created_at, revoked_at`;
  const issue = (tx: Tx, a: Agency) =>
    asUser(
      tx,
      a.user,
      (as) => as<{ id: string }[]>`select public.issue_view_link(${a.projectId}, 'northlight-digital') as id`,
    ).then((rows) => rows[0]!.id);
  const live = async (tx: Tx, a: Agency) => (await views(tx, a)).find((view) => !view.revoked)!;
  const passcode = (tx: Tx, a: Agency, id: string, code: string | null) =>
    asUser(tx, a.user, (as) => as`select public.set_view_passcode(${id}, ${code})`);
  const unlock = (tx: Tx, t: string, code: string) =>
    asAnon(
      tx,
      (as) => as<{ opened: { state: string; pass?: string; until?: string } }[]>`
        select public.unlock_view(${t}, ${code}) as opened`,
    ).then((rows) => rows[0]!.opened);
  const open = (tx: Tx, id: string, pass: string | null) =>
    tx<{ open: boolean }[]>`
      select private.view_open(l, ${pass}) as open from public.client_links l where l.id = ${id}`.then(
      (rows) => rows[0]!.open,
    );

  it('is one at a time: a new one stops the old and keeps its sections and passcode', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const first = await issue(tx, a);
      expect(await views(tx, a)).toMatchObject([
        { id: first, sections: [...DEFAULT_VIEW_SECTIONS], has_passcode: false, revoked: false },
      ]);
      await asUser(
        tx,
        a.user,
        (as) => as`select public.set_view_sections(${first}, ${['fixes', 'tiles', 'tiles']})`,
      );
      await passcode(tx, a, first, '4821');
      const second = await issue(tx, a);
      const all = await views(tx, a);
      expect(all).toHaveLength(2);
      expect(all.find((view) => view.id === first)).toMatchObject({ revoked: true });
      expect(all.find((view) => view.id === second)).toMatchObject({
        sections: ['tiles', 'fixes'],
        has_passcode: true,
        revoked: false,
      });
      const old = all.find((view) => view.id === first)!;
      expect(await unlock(tx, old.token, '4821')).toEqual({ state: 'closed' });
      expect(await unlock(tx, (await live(tx, a)).token, '4821')).toMatchObject({ state: 'open' });
      const gone = await refusal(
        asUser(tx, a.user, (as) => as`select public.set_view_sections(${first}, '{tiles}')`),
      );
      expect(gone.hint).toBe('view_revoked');
      for (const wrong of [[], ['billing'], ['tiles', 'settings']]) {
        const refused = await refusal(
          asUser(tx, a.user, (as) => as`select public.set_view_sections(${second}, ${wrong})`),
        );
        expect(refused.hint).toBe('view_sections');
      }
      expect(await actions(tx, a)).toEqual([
        'view.link_issued',
        'view.sections_changed',
        'view.passcode_set',
        'view.link_reissued',
      ]);
    });
  });

  it('opens with the passcode alone, which nobody can read back', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await issue(tx, a);
      expect(await open(tx, id, null)).toBe(true);
      const { token: t } = await live(tx, a);
      expect(await unlock(tx, t, '4821')).toEqual({ state: 'closed' });

      await passcode(tx, a, id, '4821');
      const [{ passcode_hash: hash }] = (await tx`
        select passcode_hash from public.client_links where id = ${id}`) as unknown as [
        { passcode_hash: string },
      ];
      expect(hash).toMatch(/^\$2a\$10\$/);
      expect(hash).not.toContain('4821');
      expect(await open(tx, id, null)).toBe(false);
      expect(await unlock(tx, t, '4822')).toEqual({ state: 'wrong' });
      const { pass, until } = await unlock(tx, t, '4821');
      expect(Date.parse(until!)).toBeGreaterThan(Date.now() + 6 * 86_400_000);
      expect(await open(tx, id, pass!)).toBe(true);
      // Not a pass: words, a longer life written into it, and one that has run out.
      const [seconds, seal] = pass!.split('.') as [string, string];
      for (const forged of ['', 'open', `${Number(seconds) + 60}.${seal}`, `${seconds}.${'0'.repeat(64)}`])
        expect(await open(tx, id, forged), forged).toBe(false);
      const [past] = await tx<{ pass: string }[]>`
        select private.view_pass(l, extract(epoch from now())::bigint - 1) as pass
        from public.client_links l where l.id = ${id}`;
      expect(await open(tx, id, past!.pass)).toBe(false);
      // A new passcode ends every pass the old one earned; none at all opens the view to anyone.
      await passcode(tx, a, id, '4821');
      expect(await open(tx, id, pass!)).toBe(false);
      await passcode(tx, a, id, null);
      expect(await open(tx, id, null)).toBe(true);

      for (const bad of ['x'.repeat(PASSCODE_MIN - 1), 'x'.repeat(PASSCODE_MAX + 1), ''])
        expect((await refusal(passcode(tx, a, id, bad))).hint).toBe('view_passcode');
    });
  });

  it('closes the door for a quarter of an hour after ten wrong passcodes', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const id = await issue(tx, a);
      await passcode(tx, a, id, '4821');
      const { token: t } = await live(tx, a);
      for (let n = 1; n < 10; n += 1) expect(await unlock(tx, t, `000${n}`)).toEqual({ state: 'wrong' });
      expect(await unlock(tx, t, '0010')).toMatchObject({ state: 'wait' });
      // The right one waits as well, or the wait would tell which it is.
      expect(await unlock(tx, t, '4821')).toMatchObject({ state: 'wait' });
      await tx`update public.client_links set passcode_locked_until = now() where id = ${id}`;
      expect(await unlock(tx, t, '4821')).toMatchObject({ state: 'open' });
      const [row] = await tx`
        select passcode_tries, passcode_locked_until from public.client_links where id = ${id}`;
      expect(row).toEqual({ passcode_tries: 0, passcode_locked_until: null });
    });
  });
});

describe('what the live view shows (F6-12, F6-15)', () => {
  interface Shared {
    readonly state: string;
    readonly path: string;
    readonly agency: Record<string, unknown>;
    readonly sections: string[];
    readonly client: { readonly id: string; readonly name: string } | null;
    readonly week: string | null;
    readonly checked_on: string | null;
    readonly questions: { readonly id: string; readonly text: string }[];
    readonly brands: { readonly name: string }[];
    readonly fixes: { readonly title: string }[];
    readonly rows: { readonly metric: string; readonly week: string; readonly detail: unknown }[];
  }
  const shared = (tx: Tx, t: string, pass: string | null = null) =>
    asAnon(tx, (as) => as<{ view: Shared | null }[]>`select public.shared_view(${t}, ${pass}) as view`).then(
      (rows) => rows[0]!.view,
    );

  /** A client with a live view, its week of 23 November computed and checked on Thursday the 26th. */
  async function checked(tx: Tx) {
    const user = await createUser(tx, 'priya', { confirmed: true });
    const ws = await createWorkspace(tx, user, 'agency', 'Northlight Digital', 'growth');
    const { projectId, clientBrandId, rivalBrandId, promptId } = await fillWorkspace(tx, user, ws.id, {
      invite: false,
    });
    const a: Agency = { user, workspaceId: ws.id, projectId };
    const { checkId } = await fillCheck(tx, a, {
      promptId,
      at: '2026-11-26T06:00:00Z',
      runs: everyRun(() => ({})),
    });
    const [link] = await asUser(
      tx,
      user,
      (as) => as<{ id: string }[]>`select public.issue_view_link(${projectId}, 'northlight-digital') as id`,
    );
    const [{ token: t }] = (await tx`
      select token from public.client_links where id = ${link!.id}`) as unknown as [{ token: string }];
    /** A computed number, of the week as a whole unless it says more. */
    const metric = (name: string, over: Record<string, unknown> = {}) =>
      tx`insert into public.metric_values
           ${tx({
             workspace_id: a.workspaceId,
             project_id: projectId,
             week: '2026-11-23',
             grain: 'week',
             metric: name,
             brand_id: clientBrandId,
             value: 0.4,
             runs: 3,
             n_valid: 11,
             n_requested: 12,
             ...over,
           })}`;
    const cell = {
      grain: 'prompt',
      check_id: checkId,
      checked_on: '2026-11-26',
      prompt_version_id: promptId,
    };
    return { a, linkId: link!.id, token: t, metric, cell, promptId, rivalBrandId };
  }
  const show = (tx: Tx, a: Agency, linkId: string, sections: readonly string[]) =>
    asUser(tx, a.user, (as) => as`select public.set_view_sections(${linkId}, ${[...sections]})`);

  it('gives each section its own numbers, and none of a section the agency left out', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { a, linkId, token: t, metric, cell, promptId, rivalBrandId } = await checked(tx);
      const [sub] = await tx<{ id: string }[]>`
        insert into public.brands (workspace_id, project_id, name, role, parent_brand_id)
        select workspace_id, project_id, 'PipeLoop Lite', 'rival', id from public.brands where id = ${rivalBrandId}
        returning id`;
      for (const name of ['mention_rate', 'share_of_voice', 'average_position', 'citation_rate'])
        for (const week of ['2026-11-23', '2026-11-16', '2026-09-07', '2026-08-31'])
          await metric(name, { week, detail: tx.json({ sum_sq: 9 }) });
      for (const name of ['share_of_voice', 'sentiment_positive', 'phrases'])
        for (const brand of [rivalBrandId, sub!.id])
          await metric(name, { brand_id: brand, detail: tx.json({ phrases: [{ text: 'easy', count: 2 }] }) });
      const label = { labels: ['b'], previous: ['a'] };
      await metric('model_label_changed', { brand_id: null, engine: 'gemini', detail: tx.json(label) });
      await metric('mention_rate', { ...cell, engine: 'chatgpt' });
      await metric('mention_rate', { ...cell, engine: 'chatgpt', brand_id: rivalBrandId });
      const winners = {
        runs: 3,
        brands: [{ key: 'pipeloop', name: 'PipeLoop', k: 3 }],
        sources: [{ kind: 'own' }],
      };
      await metric('cell', { ...cell, engine: 'chatgpt', brand_id: null, detail: tx.json(winners) });
      // Numbers for the agency's own screens alone.
      await metric('mention_rate', { branded: true });
      await metric('mention_rate', { engine: 'gemini' });
      await metric('mention_rate', { engine: 'gemini', model_label: 'gemini-3-pro' });
      await metric('share_of_voice', { intent: 'discovery' });
      await metric('gap_rate', { brand_id: rivalBrandId });
      await metric('new_brands', { brand_id: null });
      await fillSources(tx, a.workspaceId, { projectId: a.projectId, promptId, rivalBrandId });

      const seen = async (...sections: string[]) => {
        await show(tx, a, linkId, sections);
        const view = (await shared(tx, t))!;
        expect(view).toMatchObject({
          state: 'open',
          path: 'northlight-digital',
          sections,
          name: 'Corvana CRM',
          market: 'IN',
          client: { name: 'Corvana' },
          week: '2026-11-23',
          checked_on: '2026-11-26',
        });
        const { questions, brands, fixes } = view;
        const rows = view.rows.map(({ metric: name, week }) => `${name} ${week.slice(5)}`).sort();
        return {
          rows,
          questions: questions.map((question) => question.text),
          brands: brands.map((brand) => brand.name),
          fixes: fixes.map((fix) => fix.title),
        };
      };
      const nothing = { rows: [], questions: [], brands: [], fixes: [] };
      expect(await seen('tiles')).toEqual({
        ...nothing,
        rows: ['average_position', 'citation_rate', 'mention_rate', 'share_of_voice'].flatMap((name) => [
          `${name} 11-16`,
          `${name} 11-23`,
        ]),
      });
      // Twelve weeks of it: the week of 7 September is the first, the one before is out.
      expect(await seen('trend')).toEqual({
        ...nothing,
        rows: [
          'model_label_changed 11-23',
          'share_of_voice 09-07',
          'share_of_voice 11-16',
          'share_of_voice 11-23',
        ],
      });
      const question = 'best crm for small business in india';
      expect(await seen('prompts')).toEqual({
        ...nothing,
        rows: ['mention_rate 11-23'],
        questions: [question],
      });
      expect(await seen('perception')).toEqual({
        ...nothing,
        rows: ['phrases 11-23', 'sentiment_positive 11-23', 'share_of_voice 11-23', 'share_of_voice 11-23'],
        brands: ['Corvana', 'PipeLoop'],
      });
      expect(await seen('matrix')).toEqual({ ...nothing, rows: ['cell 11-23'], questions: [question] });
      expect(await seen('fixes')).toEqual({
        ...nothing,
        fixes: ['Publish a Corvana vs PipeLoop comparison page'],
      });

      // What a number was computed from stays inside, except what its section draws.
      await show(tx, a, linkId, ['tiles', 'matrix']);
      const view = (await shared(tx, t))!;
      const detail = (name: string) =>
        view.rows.filter((row) => row.metric === name).map((row) => row.detail);
      expect(detail('average_position')).toEqual([null, null]);
      expect(detail('cell')).toEqual([{ runs: 3, brands: winners.brands }]);
      expect(Object.keys(view.rows[0]!)).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^(id|workspace_id|project_id|computed_at)$/)]),
      );
      expect(JSON.stringify(view)).not.toContain(a.workspaceId);
    });
  });

  it('lists the questions as they are asked now, an edited one in its old place, no branded or paused one', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { a, linkId, token: t } = await checked(tx);
      await fillPrompt(tx, a, 'crm with whatsapp');
      await fillPrompt(tx, a, 'is corvana any good', { branded: true });
      const paused = await fillPrompt(tx, a, 'cheapest crm');
      await show(tx, a, linkId, ['prompts']);
      await asUser(tx, a.user, async (as) => {
        await as`update public.prompts set status = 'paused' where id = ${paused}`;
        await as`select public.edit_prompt_text(id, 'best crm in india', false) from public.prompts
                 where project_id = ${a.projectId} and text = 'best crm for small business in india'`;
      });
      expect((await shared(tx, t))!.questions.map((question) => question.text)).toEqual([
        'best crm in india',
        'crm with whatsapp',
      ]);
    });
  });

  it('lists the work under way first, then what is to do, then what was done, the latest first', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { a, linkId, token: t } = await checked(tx);
      const day = (at: string) => `2026-11-${at}T09:00:00Z`;
      for (const [title, status, created, done, won] of [
        ['Won early', 'won', '01', '03', '10'],
        ['Done', 'done', '02', '12', null],
        ['Won late', 'won', '01', '02', '20'],
        ['To do, older', 'todo', '04', null, null],
        ['Under way', 'in_progress', '05', null, null],
        ['To do, newer', 'todo', '06', null, null],
      ] as const)
        await tx`
          insert into public.fixes
            (workspace_id, project_id, type, title, status, created_at, done_at, won_at, won_note)
          values (
            ${a.workspaceId}, ${a.projectId}, 'community', ${title}, ${status}, ${day(created)},
            ${done && day(done)}, ${won && day(won)}, ${won && 'Seen in the answers.'}
          )`;
      await show(tx, a, linkId, ['fixes']);
      expect((await shared(tx, t))!.fixes).toEqual([
        { title: 'Under way', status: 'in_progress' },
        { title: 'To do, newer', status: 'todo' },
        { title: 'To do, older', status: 'todo' },
        { title: 'Done', status: 'done' },
        { title: 'Won late', status: 'won' },
        { title: 'Won early', status: 'won' },
      ]);
    });
  });

  it('says nothing but whom to ask until the passcode is given, or once the link has stopped', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { a, linkId, token: t, metric } = await checked(tx);
      await metric('mention_rate');
      await asUser(tx, a.user, (as) => as`select public.set_view_passcode(${linkId}, '4821')`);
      const bare = (state: string) => ({
        state,
        path: 'northlight-digital',
        agency: { name: 'Northlight Digital', white_label: true, branding: null, contact: a.user.email },
      });
      expect(await shared(tx, t)).toEqual(bare('locked'));
      expect(await shared(tx, t, 'open')).toEqual(bare('locked'));
      // The agency's own people see what their client sees.
      const [own] = await asUser(tx, a.user, (as) => as`select public.shared_view(${t}) as view`);
      expect(own!.view).toEqual(bare('locked'));
      const [{ opened }] = (await asAnon(
        tx,
        (as) => as`select public.unlock_view(${t}, '4821') as opened`,
      )) as unknown as [{ opened: { pass: string } }];
      expect(await shared(tx, t, opened.pass)).toMatchObject({ state: 'open', week: '2026-11-23' });

      await archive(tx, a);
      expect(await shared(tx, t, opened.pass)).toEqual(bare('stopped'));
      await tx`update public.projects set status = 'active' where id = ${a.projectId}`;
      expect(await shared(tx, t, opened.pass)).toMatchObject({ state: 'open' });
      await asUser(
        tx,
        a.user,
        (as) => as`select public.issue_view_link(${a.projectId}, 'northlight-digital')`,
      );
      expect(await shared(tx, t, opened.pass)).toEqual(bare('stopped'));
    });
  });

  it('opens before the first check, with nothing in it yet, and never by another kind of link', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { a, token: t } = await checked(tx);
      expect(await shared(tx, t)).toMatchObject({ state: 'open', week: null, checked_on: null, rows: [] });
      const filled = await fillReport(tx, a);
      await asUser(tx, a.user, (as) => as`select public.approve_report(${filled.reportId})`);
      for (const other of [filled.token, token(), '', 'x']) expect(await shared(tx, other), other).toBeNull();
    });
  });
});

describe('branding and files (F6-01, SP-33)', () => {
  it('keeps the sender’s name and the reply-to with the rest, for Owners and Admins alone', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const member = await createUser(tx, 'member');
      await tx`insert into public.members (workspace_id, user_id, role) values (${a.workspaceId}, ${member.id}, 'member')`;
      const set = (user: TestUser, sender: string, reply: string) =>
        asUser(
          tx,
          user,
          (as) => as`insert into public.workspace_branding (workspace_id, sender_name, reply_to)
                     values (${a.workspaceId}, ${sender}, ${reply})
                     on conflict (workspace_id) do update set sender_name = excluded.sender_name, reply_to = excluded.reply_to`,
        );
      const saved = () =>
        tx`select sender_name, reply_to from public.workspace_branding where workspace_id = ${a.workspaceId}`;
      await expect(set(member, 'Northlight', 'hello@northlight.example')).rejects.toThrow(
        /row-level security/,
      );
      await set(a.user, '  Northlight   Digital ', ' Hello@Northlight.example ');
      expect(await saved()).toEqual([
        { sender_name: 'Northlight Digital', reply_to: 'hello@northlight.example' },
      ]);
      // Nothing that could make the From line name another address.
      for (const name of ['Northlight <x@y.example>', 'x@y.example', 'a"b', 'N'.repeat(81)])
        await expect(set(a.user, name, ''), name).rejects.toThrow(/workspace_branding_sender_name/);
      await expect(set(a.user, 'Northlight', 'not an address')).rejects.toThrow(
        /workspace_branding_reply_to/,
      );
      await set(a.user, ' ', '');
      expect(await saved()).toEqual([{ sender_name: null, reply_to: null }]);
    });
  });

  it('deletes a report’s PDF with it, and its link and emails', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await agency(tx);
      const { reportId } = await fillReports(tx, a.user, a);
      await tx`update public.client_reports set pdf_state = 'ready', pdf_key = 'reports/clients/gone.pdf', pdf_bytes = 9
               where id = ${reportId}`;
      await tx`delete from public.projects where id = ${a.projectId}`;
      for (const table of ['client_reports', 'report_deliveries', 'report_recipients', 'client_links'])
        expect(
          await tx`select 1 from ${tx(`public.${table}`)} where workspace_id = ${a.workspaceId}`,
          table,
        ).toHaveLength(0);
      expect(
        await tx`select key from private.files_to_delete where key = 'reports/clients/gone.pdf'`,
      ).toHaveLength(1);
    });
  });
});
