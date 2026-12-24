import type { ReportKind, ReportSendDay } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  cancelStoppedDeliveries,
  claimDelivery,
  claimReport,
  claimReportPdf,
  DELIVERY_STALE_MS,
  dueSchedules,
  endLostReports,
  failDelivery,
  failDueDeliveries,
  failReport,
  failReportPdf,
  fileScheduledReport,
  noteSent,
  publishReport,
  REPORT_STALE_MS,
  reportBrandingRow,
  saveReportPdf,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillReport,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

// A client report's way through the database (step 13; F6-06, F6-07, F6-10): when its schedule files it,
// who makes it and once only, what is stored of it, and when its PDF and its emails are due. Every test
// runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const at = (time: string) => new Date(`2026-${time}Z`);
const plus = (time: Date, ms: number) => new Date(time.getTime() + ms);
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** 7:00 in India on 1 December, two hours before Meera's 9:00. */
const FIRST = at('12-01T01:30:00');

async function start(tx: Tx) {
  // What other suites commit from here on stays out of this transaction's sight.
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.projects set status = 'archived' where status <> 'archived'`;
  await cancelStoppedDeliveries(tx);
  const priya = await createUser(tx, 'priya', { confirmed: true });
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const { projectId, promptId } = await fillWorkspace(tx, priya, ws.id, { invite: false });
  const project = { workspaceId: ws.id, projectId };

  const schedule = (
    kind: ReportKind,
    on: ReportSendDay,
    { hold = true, enabled = true, since = at('11-10T10:00:00') } = {},
  ) => tx`
    insert into public.report_schedules (workspace_id, project_id, kind, enabled, send_on, hold, since)
    values (${ws.id}, ${projectId}, ${kind}, ${enabled}, ${on}, ${hold}, ${since})`;
  const reader = async (name: string, zone = 'Asia/Kolkata') => {
    const [row] = await asUser(
      tx,
      priya,
      (as) => as<{ id: string }[]>`
        select public.add_report_recipient(${projectId}, ${`${name}@corvana.example`}, ${name}, null, ${zone}) as id`,
    );
    return row!.id;
  };
  const reports = () =>
    tx<Record<string, unknown>[]>`
      select r.*, r.period_from::text as period_from, r.period_to::text as period_to, r.send_on::text as send_on
      from public.client_reports r where r.project_id = ${projectId} order by r.period_from, r.created_at`;
  const deliveries = () =>
    tx<Record<string, unknown>[]>`
      select * from public.report_deliveries where project_id = ${projectId} order by due_at, email`;
  /** Files what is due and says what came of it. */
  const file = async (now: Date) => {
    const done: (string | null)[] = [];
    for (const due of await dueSchedules(tx, now)) done.push(await fileScheduledReport(tx, due, now));
    return done;
  };
  const check = (time: string, options: { open?: boolean; promptId?: string } = {}) =>
    fillCheck(tx, project, {
      promptId: options.promptId ?? promptId,
      at: `2026-${time}Z`,
      runs: everyRun(() => ({})).slice(0, 1),
      open: options.open,
    });
  return { priya, project, promptId, schedule, reader, reports, deliveries, file, check };
}

/** One made report, its emails queued for the 9:00 of 1 December, as `now` needs them. */
async function released(tx: Tx, { kind = 'monthly' }: { readonly kind?: ReportKind } = {}) {
  const world = await start(tx);
  const recipientId = await world.reader('meera');
  const report = await fillReport(tx, world.project, {
    kind,
    from: kind === 'monthly' ? '2026-11-01' : '2026-11-23',
    sendOn: '2026-12-01',
  });
  await tx`update public.client_reports set hold = false where id = ${report.reportId}`;
  await tx`select private.release_report(${report.reportId}, null)`;
  // The database queues by its own clock.
  await tx`update public.report_deliveries set due_at = ${at('12-01T03:30:00')} where report_id = ${report.reportId}`;
  return { ...world, ...report, recipientId };
}

const MADE = {
  report: { version: 1, kind: 'monthly', title: 'November 2026 report', evidence: [] },
  branding: { owner: 'agency', name: 'Northlight Digital' },
  baseline: true,
  agencyPath: 'northlight-digital',
};

describe('a schedule files its report (F6-06)', () => {
  it('two hours before its first reader is due it, once, for the month before', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, reader, reports, file, project } = await start(tx);
      await schedule('monthly', 'first_of_month');
      await reader('meera');
      await reader('nadia', 'Europe/London');
      expect(await dueSchedules(tx, plus(FIRST, -1_000))).toEqual([]);
      expect(await file(FIRST)).toEqual(['filed']);
      expect(await file(plus(FIRST, 60_000))).toEqual([]);
      expect(await reports()).toMatchObject([
        {
          workspace_id: project.workspaceId,
          kind: 'monthly',
          period_from: '2026-11-01',
          period_to: '2026-12-01',
          trigger: 'schedule',
          send_on: '2026-12-01',
          hold: true,
          state: 'preparing',
          created_at: FIRST,
        },
      ]);
    });
  });

  it('goes by its market’s clock while nobody is on the list', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, file } = await start(tx);
      await schedule('monthly', 'first_of_month');
      expect(await file(plus(FIRST, -1_000))).toEqual([]);
      expect(await file(FIRST)).toEqual(['filed']);
    });
  });

  it('never before its period is over, wherever 9:00 comes first', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, reader, file, reports } = await start(tx);
      await schedule('monthly', 'first_of_month');
      // 9:00 in Auckland on the 1st is 20:00 in UTC on the 30th.
      await reader('nadia', 'Pacific/Auckland');
      expect(await file(at('11-30T18:00:00'))).toEqual([null]);
      expect(await file(at('12-01T00:00:00'))).toEqual(['filed']);
      expect(await reports()).toHaveLength(1);
    });
  });

  it('files both kinds, each on its own day', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, file, reports } = await start(tx);
      await schedule('monthly', 'second_working_day');
      await schedule('weekly', 'monday', { since: at('12-01T00:00:00') });
      // Tuesday 1 December 2026 is the first working day; Monday 7 December the next Monday.
      await file(at('12-02T01:30:00'));
      await file(at('12-07T01:30:00'));
      expect(await reports()).toMatchObject([
        { kind: 'monthly', period_from: '2026-11-01', send_on: '2026-12-02' },
        { kind: 'weekly', period_from: '2026-11-30', period_to: '2026-12-07', send_on: '2026-12-07' },
      ]);
    });
  });

  it('catches up for three days after an outage, and lets an older day go', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule } = await start(tx);
      await schedule('monthly', 'first_of_month');
      expect(await dueSchedules(tx, at('12-04T12:00:00'))).toHaveLength(1);
      expect(await dueSchedules(tx, at('12-05T00:00:00'))).toEqual([]);
    });
  });

  it('starts with the next day when it was turned on after 9:00', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule } = await start(tx);
      await schedule('monthly', 'first_of_month', { since: at('12-01T03:30:00') });
      expect(await dueSchedules(tx, at('12-01T04:00:00'))).toEqual([]);
      expect(await dueSchedules(tx, at('12-31T23:00:00'))).toEqual([]);
      expect(await dueSchedules(tx, new Date('2027-01-01T01:30:00Z'))).toMatchObject([{ day: '2027-01-01' }]);
    });
  });

  it('files nothing when it is off, its project is paused or its plan has ended (F6-14)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, project } = await start(tx);
      await schedule('weekly', 'monday', { enabled: false });
      await schedule('monthly', 'first_of_month');
      const due = () => dueSchedules(tx, FIRST);
      expect(await due()).toMatchObject([{ kind: 'monthly' }]);
      await tx`update public.projects set status = 'paused' where id = ${project.projectId}`;
      expect(await due()).toEqual([]);
      await tx`update public.projects set status = 'active' where id = ${project.projectId}`;
      expect(await due()).toHaveLength(1);
      await tx`
        update public.workspaces set plan_id = 'pilot', plan_started_at = now() - interval '31 days',
                                     plan_ends_at = now() - interval '1 day'
        where id = ${project.workspaceId}`;
      expect(await due()).toEqual([]);
    });
  });

  it('files nothing for a month that a person has sent in full, or that was discarded', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, reader, project, priya, file, reports } = await start(tx);
      await schedule('monthly', 'first_of_month');
      await reader('meera');
      const { reportId } = await fillReport(tx, project, { from: '2026-11-01' });
      await tx`update public.client_reports set made_at = ${at('12-01T00:20:00')} where id = ${reportId}`;
      await asUser(tx, priya, (as) => as`select public.approve_report(${reportId})`);
      expect(await file(FIRST)).toEqual([null]);

      // Sent while the month still ran, it was not the month's report.
      await tx`update public.client_reports set made_at = ${at('11-28T09:00:00')} where id = ${reportId}`;
      expect(await file(FIRST)).toEqual(['filed']);
      const scheduled = (await reports()).find((row) => row.trigger === 'schedule')!;
      await asUser(tx, priya, (as) => as`select public.discard_report(${scheduled.id as string})`);
      expect(await file(plus(FIRST, HOUR_MS))).toEqual([]);
      expect(await reports()).toHaveLength(2);
    });
  });
});

describe('a person’s own draft of the same month (S13-08)', () => {
  it('becomes the schedule’s, as it was read, when it holds the whole month', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, reader, project, file, reports, deliveries } = await start(tx);
      await schedule('monthly', 'first_of_month', { hold: false });
      await reader('meera');
      const { reportId } = await fillReport(tx, project, { from: '2026-11-01' });
      await tx`update public.client_reports set made_at = ${at('12-01T00:20:00')} where id = ${reportId}`;
      expect(await file(FIRST)).toEqual(['taken']);
      // Its schedule holds nothing back, so out it goes.
      expect(await reports()).toMatchObject([
        { id: reportId, trigger: 'schedule', send_on: '2026-12-01', state: 'released', released_by: null },
      ]);
      expect(await deliveries()).toMatchObject([{ email: 'meera@corvana.example', state: 'due' }]);
    });
  });

  it('is made afresh when it was made before the month was over, and keeps its comments', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, project, priya, file, reports } = await start(tx);
      await schedule('monthly', 'first_of_month');
      const { reportId } = await fillReport(tx, project, { from: '2026-11-01' });
      await asUser(
        tx,
        priya,
        (as) => as`select public.comment_report(${reportId}, 'report', 'A strong month.')`,
      );
      await tx`
        update public.client_reports
        set made_at = ${at('11-28T09:00:00')}, created_at = ${at('11-28T08:59:00')}, attempts = 2
        where id = ${reportId}`;
      expect(await file(FIRST)).toEqual(['taken']);
      expect(await reports()).toMatchObject([
        {
          id: reportId,
          trigger: 'schedule',
          state: 'preparing',
          hold: true,
          report: null,
          made_at: null,
          attempts: 0,
          // It waits for the month's last answers as any scheduled one does.
          created_at: FIRST,
          comments: { report: 'A strong month.' },
        },
      ]);
    });
  });
});

describe('a Friday’s summary (S13-01)', () => {
  const FRIDAY = at('11-27T01:30:00');

  it('covers its own week once every question has had its turn', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, check, file, reports } = await start(tx);
      await schedule('weekly', 'friday');
      await check('11-26T06:00:00');
      expect(await file(FRIDAY)).toEqual(['filed']);
      expect(await reports()).toMatchObject([{ period_from: '2026-11-23', send_on: '2026-11-27' }]);
    });
  });

  it('covers the week before while this one’s checks are not all in', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, check, file, reports } = await start(tx);
      await schedule('weekly', 'friday');
      await check('11-26T06:00:00', { open: true });
      expect(await file(FRIDAY)).toEqual(['filed']);
      expect(await reports()).toMatchObject([{ period_from: '2026-11-16' }]);
    });
  });

  it('covers the week before while a question has its turn to come', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, check, project, file, reports } = await start(tx);
      // It shares its answers with another project, whose turn is on Saturday (F2-07).
      const [later] = await tx<{ id: string }[]>`
        insert into public.prompts (workspace_id, project_id, text, intent, language, country, created_at)
        values (${project.workspaceId}, ${project.projectId}, 'which crm suits a clinic', 'discovery', 'en', 'IN',
                ${at('11-02T00:00:00')})
        returning id`;
      await schedule('weekly', 'friday');
      await check('11-26T06:00:00');
      expect(await file(FRIDAY)).toEqual(['filed']);
      expect(await reports()).toMatchObject([{ period_from: '2026-11-16' }]);

      // The next Friday the week before is reported already, so this week's it is.
      await check('12-03T06:00:00');
      await check('12-04T00:00:00', { promptId: later!.id });
      expect(await file(at('12-04T01:30:00'))).toEqual(['filed']);
      expect((await reports()).map((row) => row.period_from)).toEqual(['2026-11-16', '2026-11-30']);
    });
  });
});

describe('a report is made by one worker at a time (F6-07)', () => {
  it('a person’s first, and again after five minutes when its worker went away', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, project, file, reports } = await start(tx);
      await schedule('monthly', 'first_of_month');
      await file(FIRST);
      await tx`
        insert into public.client_reports (workspace_id, project_id, kind, period_from, period_to, trigger, hold)
        values (${project.workspaceId}, ${project.projectId}, 'weekly', '2026-11-23', '2026-11-30', 'person', true)`;
      const first = await claimReport(tx, FIRST);
      expect(first).toMatchObject({
        ...project,
        trigger: 'person',
        period: { kind: 'weekly', from: '2026-11-23', to: '2026-11-30' },
        attempt: 1,
        claimedAt: FIRST,
      });
      expect(await claimReport(tx, FIRST)).toMatchObject({
        trigger: 'schedule',
        period: { kind: 'monthly', from: '2026-11-01', to: '2026-12-01' },
      });
      expect(await claimReport(tx, plus(FIRST, REPORT_STALE_MS - 1))).toBeNull();
      expect(await claimReport(tx, plus(FIRST, REPORT_STALE_MS))).toMatchObject({ attempt: 2 });
      expect((await reports()).map((row) => row.attempts).sort()).toEqual([1, 2]);
    });
  });

  it('after the period’s last answers are in and read, for a day at most', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, check, file } = await start(tx);
      await schedule('monthly', 'first_of_month');
      const { checkId } = await check('11-30T23:00:00', { open: true });
      await file(FIRST);
      expect(await claimReport(tx, FIRST)).toBeNull();
      await tx`update public.checks set status = 'complete', closed_at = now() where id = ${checkId}`;
      await tx`update public.extractions set status = 'pending_llm'`;
      // Asked for by the database, whose clock is not this test's.
      await tx`delete from public.metric_requests`;
      expect(await claimReport(tx, FIRST)).toBeNull();
      expect(await claimReport(tx, plus(FIRST, DAY_MS))).toMatchObject({ attempt: 1 });
    });
  });

  it('for a person with what is in, once the metrics of it are computed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { check, project } = await start(tx);
      await check('11-26T06:00:00', { open: true });
      await tx`
        insert into public.client_reports (workspace_id, project_id, kind, period_from, period_to, trigger, hold)
        values (${project.workspaceId}, ${project.projectId}, 'monthly', '2026-11-01', '2026-12-01', 'person', true)`;
      await tx`
        insert into public.metric_requests (workspace_id, project_id, week, requested_at)
        values (${project.workspaceId}, ${project.projectId}, '2026-11-23', ${plus(FIRST, -60_000)})`;
      expect(await claimReport(tx, FIRST)).toBeNull();
      // A request nobody answers holds a report up for an hour.
      expect(await claimReport(tx, plus(FIRST, HOUR_MS))).not.toBeNull();
    });
  });

  it('and is given up after three tries, or when its project is not tracked any more', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, file, project, reports } = await start(tx);
      const failures = { tried: 'went_wrong', untracked: 'not_tracked' };
      await schedule('monthly', 'first_of_month');
      await file(FIRST);
      let now = FIRST;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        expect(await claimReport(tx, now)).toMatchObject({ attempt });
        expect(await endLostReports(tx, now, failures)).toBe(0);
        now = plus(now, REPORT_STALE_MS);
      }
      expect(await claimReport(tx, now)).toBeNull();
      expect(await endLostReports(tx, now, failures)).toBe(1);
      expect(await reports()).toMatchObject([{ state: 'failed', failure: 'went_wrong', claimed_at: null }]);

      await tx`update public.client_reports set state = 'preparing', failure = null, attempts = 0`;
      await tx`update public.projects set status = 'paused' where id = ${project.projectId}`;
      expect(await claimReport(tx, now)).toBeNull();
      expect(await endLostReports(tx, now, failures)).toBe(1);
      expect(await reports()).toMatchObject([{ state: 'failed', failure: 'not_tracked' }]);
    });
  });
});

describe('what is stored of a made report (F6-03, F6-08)', () => {
  it('is frozen under its claim alone, with one link for good', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, reader, file, reports, deliveries, priya, project } = await start(tx);
      await schedule('monthly', 'first_of_month');
      await reader('meera');
      await file(FIRST);
      const job = (await claimReport(tx, FIRST))!;
      const links = () =>
        tx<{ token: string; agency_path: string }[]>`
          select token, agency_path from public.client_links where report_id = ${job.id}`;
      expect(await publishReport(tx, { ...job, claimedAt: plus(FIRST, 1) }, MADE, FIRST)).toBeNull();
      expect(await reports()).toMatchObject([{ state: 'preparing', report: null }]);
      expect(await links()).toEqual([]);

      // Held, because the schedule holds: no emails, and nothing to print.
      expect(await publishReport(tx, job, MADE, FIRST)).toBe('held');
      expect(await reports()).toMatchObject([
        {
          state: 'held',
          report: MADE.report,
          branding: MADE.branding,
          baseline: true,
          made_at: FIRST,
          claimed_at: null,
          pdf_state: 'none',
        },
      ]);
      expect(await deliveries()).toEqual([]);
      const [link] = await links();
      expect(link).toMatchObject({ agency_path: 'northlight-digital' });
      expect(await publishReport(tx, job, MADE, FIRST)).toBeNull();

      // Asked for again by a person, it is another report behind the same link.
      await tx`update public.client_reports set period_from = ${'2026-11-01'} where id = ${job.id}`;
      await asUser(
        tx,
        priya,
        (as) => as`select public.request_report(${project.projectId}, 'monthly', '2026-11-01')`,
      );
      const later = plus(FIRST, HOUR_MS);
      const again = (await claimReport(tx, later))!;
      expect(again.id).toBe(job.id);
      expect(await publishReport(tx, again, { ...MADE, baseline: false }, later)).toBe('held');
      expect(await reports()).toMatchObject([{ made_at: later, baseline: false }]);
      expect(await links()).toEqual([link]);
    });
  });

  it('goes out by itself when nobody has to approve it and somebody is on the list', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, reader, file, reports, deliveries } = await start(tx);
      await schedule('monthly', 'first_of_month', { hold: false });
      await file(FIRST);
      const job = (await claimReport(tx, FIRST))!;
      expect(await publishReport(tx, job, MADE, FIRST)).toBe('held');
      expect(await reports()).toMatchObject([{ state: 'held', hold: false }]);

      await tx`update public.client_reports set state = 'preparing', claimed_at = ${FIRST}`;
      await reader('meera');
      expect(await publishReport(tx, job, MADE, FIRST)).toBe('released');
      expect(await reports()).toMatchObject([{ state: 'released', released_by: null, pdf_state: 'pending' }]);
      expect(await deliveries()).toMatchObject([{ email: 'meera@corvana.example', state: 'due', round: 1 }]);
    });
  });

  it('is why it could not be made, in the words its agency gets', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { schedule, file, reports } = await start(tx);
      await schedule('monthly', 'first_of_month');
      await file(FIRST);
      const job = (await claimReport(tx, FIRST))!;
      await failReport(tx, { ...job, claimedAt: plus(FIRST, 1) }, 'no_answers');
      expect(await reports()).toMatchObject([{ state: 'preparing' }]);
      await failReport(tx, job, 'no_answers');
      expect(await reports()).toMatchObject([{ state: 'failed', failure: 'no_answers' }]);
    });
  });

  it('carries the branding its workspace has at that moment (F6-01, F6-15)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, project } = await start(tx);
      const row = () => reportBrandingRow(tx, project.workspaceId);
      expect(await row()).toEqual({
        whiteLabel: true,
        workspaceName: 'Northlight Digital',
        branding: null,
        ownerEmail: priya.email,
      });
      await asUser(
        tx,
        priya,
        (as) => as`
          insert into public.workspace_branding (workspace_id, display_name, sender_name, reply_to)
          values (${project.workspaceId}, 'Northlight', 'Northlight Reports', 'hello@northlight.example')`,
      );
      expect((await row()).branding).toEqual({
        display_name: 'Northlight',
        accent: null,
        logo: null,
        footer: null,
        cta_label: null,
        cta_url: null,
        sender_name: 'Northlight Reports',
        reply_to: 'hello@northlight.example',
      });
      // A trial shows our branding, whatever its agency has set.
      await tx`
        update public.workspaces set plan_id = 'trial', plan_started_at = now(), plan_ends_at = now() + interval '7 days'
        where id = ${project.workspaceId}`;
      expect((await row()).whiteLabel).toBe(false);
    });
  });
});

describe('a monthly report’s PDF (F6-10)', () => {
  const NOW = at('12-01T01:40:00');

  it('is printed from its link once it is out, by one worker, two minutes apart', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId, token, reports } = await released(tx);
      const job = await claimReportPdf(tx, NOW);
      expect(job).toEqual({
        id: reportId,
        agencyPath: 'northlight-digital',
        token,
        attempt: 1,
        claimedAt: NOW,
      });
      expect(await claimReportPdf(tx, plus(NOW, 60_000))).toBeNull();
      await failReportPdf(tx, job!);
      expect(await reports()).toMatchObject([{ pdf_state: 'pending' }]);
      const second = (await claimReportPdf(tx, plus(NOW, 120_000)))!;
      expect(second.attempt).toBe(2);
      // The first print came back after all, but this one is the second worker's now.
      expect(await saveReportPdf(tx, job!, { key: 'reports/clients/a.pdf', bytes: 10 })).toBe(false);
      expect(await saveReportPdf(tx, second, { key: 'reports/clients/a.pdf', bytes: 12 })).toBe(true);
      expect(await reports()).toMatchObject([
        { pdf_state: 'ready', pdf_key: 'reports/clients/a.pdf', pdf_bytes: 12, pdf_claimed_at: null },
      ]);
      expect(await claimReportPdf(tx, plus(NOW, DAY_MS))).toBeNull();
    });
  });

  it('is given up after the third try', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reports } = await released(tx);
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const job = (await claimReportPdf(tx, plus(NOW, attempt * 120_000)))!;
        expect(job.attempt).toBe(attempt);
        await failReportPdf(tx, job);
      }
      expect(await reports()).toMatchObject([{ pdf_state: 'failed' }]);
      expect(await claimReportPdf(tx, plus(NOW, DAY_MS))).toBeNull();
    });
  });

  it('is printed again when a comment comes in meanwhile (DR-01)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId, priya, reports } = await released(tx);
      const job = (await claimReportPdf(tx, NOW))!;
      await asUser(
        tx,
        priya,
        (as) => as`select public.comment_report(${reportId}, 'share_of_voice', 'The new page went live.')`,
      );
      expect(await saveReportPdf(tx, job, { key: 'reports/clients/a.pdf', bytes: 10 })).toBe(false);
      expect(await reports()).toMatchObject([{ pdf_state: 'pending', pdf_key: 'reports/clients/a.pdf' }]);
      const again = (await claimReportPdf(tx, plus(NOW, 1_000)))!;
      expect(again.attempt).toBe(1);
      expect(await saveReportPdf(tx, again, { key: 'reports/clients/a.pdf', bytes: 11 })).toBe(true);
    });
  });

  it('leaves no file behind when its report is deleted', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId } = await released(tx);
      const key = 'reports/clients/deleted.pdf';
      const waiting = () => tx`select key from private.files_to_delete where key = ${key}`;
      const job = (await claimReportPdf(tx, NOW))!;
      await tx`delete from public.client_reports where id = ${reportId}`;
      expect(await waiting()).toHaveLength(0);
      expect(await saveReportPdf(tx, job, { key, bytes: 10 })).toBe(false);
      expect(await waiting()).toHaveLength(1);
    });
  });

  it('is not printed for a link that has stopped, nor for a weekly summary', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, reports } = await released(tx);
      await tx`update public.projects set status = 'archived' where id = ${project.projectId}`;
      expect(await claimReportPdf(tx, NOW)).toBeNull();
      expect(await reports()).toMatchObject([{ pdf_state: 'pending' }]);
    });
    await inRolledBackTransaction(sql, async (tx) => {
      const { reports } = await released(tx, { kind: 'weekly' });
      expect(await reports()).toMatchObject([{ state: 'released', pdf_state: 'none' }]);
      expect(await claimReportPdf(tx, NOW)).toBeNull();
    });
  });
});

describe('a report’s emails (F6-06, F6-10)', () => {
  const NINE = at('12-01T03:30:00');
  const printed = async (tx: Tx, reportId: string) => {
    await tx`
      update public.client_reports set pdf_state = 'ready', pdf_key = 'reports/clients/a.pdf', pdf_bytes = 10
      where id = ${reportId}`;
  };

  it('are due at their reader’s 9:00, and wait for the PDF', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId, token, recipientId } = await released(tx);
      expect(await claimDelivery(tx, NINE)).toBeNull();
      await printed(tx, reportId);
      expect(await claimDelivery(tx, plus(NINE, -1_000))).toBeNull();
      const delivery = (await claimDelivery(tx, NINE))!;
      const [reader] = await tx<{ unsubscribe_token: string }[]>`
        select unsubscribe_token from public.report_recipients where id = ${recipientId}`;
      expect(delivery).toMatchObject({
        attempt: 1,
        dueAt: NINE,
        email: 'meera@corvana.example',
        name: 'meera',
        unsubscribeToken: reader!.unsubscribe_token,
        report: { version: 1 },
        branding: { owner: 'agency', name: 'Northlight Digital' },
        agencyPath: 'northlight-digital',
        token,
        pdfKey: 'reports/clients/a.pdf',
      });
      expect(await claimDelivery(tx, plus(NINE, DELIVERY_STALE_MS - 1))).toBeNull();
      expect(await claimDelivery(tx, plus(NINE, DELIVERY_STALE_MS))).toMatchObject({
        id: delivery.id,
        attempt: 2,
      });
    });
  });

  it('carry no logo out of the database, and go without a PDF that could not be printed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId } = await released(tx);
      await tx`
        update public.client_reports
        set pdf_state = 'failed', pdf_key = 'reports/clients/an-older-one.pdf',
          branding = branding || ${tx.json({ logo: 'data:image/png;base64,AAAA' })}
        where id = ${reportId}`;
      const delivery = (await claimDelivery(tx, NINE))!;
      expect(delivery.pdfKey).toBeNull();
      expect(delivery.branding).not.toHaveProperty('logo');
    });
  });

  it('are marked as they went', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId, deliveries } = await released(tx);
      await printed(tx, reportId);
      const { id } = (await claimDelivery(tx, NINE))!;
      await noteSent(tx, id, { providerId: 'email-1', withPdf: true }, NINE);
      expect(await deliveries()).toMatchObject([
        { state: 'sent', sent_at: NINE, provider_id: 'email-1', with_pdf: true, claimed_at: null },
      ]);
      expect(await claimDelivery(tx, plus(NINE, DAY_MS))).toBeNull();
      await failDelivery(tx, id, 'too late to say so');
      expect(await deliveries()).toMatchObject([{ state: 'sent', failure: null }]);
    });
  });

  it('are given up with why, one by one or all that have waited', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId, reader, priya, deliveries } = await released(tx);
      await printed(tx, reportId);
      const { id } = (await claimDelivery(tx, NINE))!;
      await failDelivery(tx, id, 'the mail service refused it.');
      expect(await deliveries()).toMatchObject([
        { state: 'failed', failure: 'the mail service refused it.', claimed_at: null },
      ]);
      await reader('aditya');
      await asUser(tx, priya, (as) => as`select public.resend_report(${reportId})`);
      const [first] = await tx<{ due_at: Date }[]>`
        select min(due_at) as due_at from public.report_deliveries where report_id = ${reportId} and state = 'due'`;
      expect(await failDueDeliveries(tx, plus(first!.due_at, -1_000), 'no email here.')).toBe(0);
      expect(await failDueDeliveries(tx, plus(first!.due_at, 1_000), 'no email here.')).toBe(2);
    });
  });

  it('do not go once their link has stopped', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { reportId, project, deliveries } = await released(tx);
      await printed(tx, reportId);
      expect(await cancelStoppedDeliveries(tx)).toBe(0);
      const { id } = (await claimDelivery(tx, NINE))!;
      await tx`update public.projects set status = 'archived' where id = ${project.projectId}`;
      expect(await cancelStoppedDeliveries(tx)).toBe(1);
      expect(await claimDelivery(tx, plus(NINE, HOUR_MS))).toBeNull();
      // It was on its way at that very moment, so it did go.
      await noteSent(tx, id, { providerId: 'email-1', withPdf: true }, NINE);
      expect(await deliveries()).toMatchObject([{ state: 'sent' }]);
    });
  });
});
