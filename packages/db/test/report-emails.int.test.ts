import type { EmailEvent, EmailEventKind } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { claimPauses, recordEmailEvent, releasePause } from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillReport,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

// What becomes of a report's emails (step 13; F6-11, F6-14, S13-09). Every test runs in a transaction
// that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOW = new Date('2026-12-01T04:00:00.000Z');
const AT = '2026-12-01T03:31:07.250Z';

/** A client's two projects with one shared reader, and a report of the first on its way to them. */
async function start(tx: Tx) {
  // What other suites commit from here on stays out of this transaction's sight.
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.report_recipients set told_at = now() where paused is not null and told_at is null`;
  const priya = await createUser(tx, 'priya', { confirmed: true });
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const { projectId } = await fillWorkspace(tx, priya, ws.id, { invite: false });
  const [second] = await tx<{ id: string }[]>`
    insert into public.projects (workspace_id, brand_name, market, language, status)
    values (${ws.id}, 'Alder Academy', 'IN', 'en', 'active') returning id`;
  for (const project of [projectId, second!.id])
    await asUser(
      tx,
      priya,
      (as) => as`select public.add_report_recipient(${project}, 'meera@corvana.example', 'Meera Kulkarni',
                                                    null, 'Asia/Kolkata')`,
    );
  await asUser(
    tx,
    priya,
    (as) =>
      as`select public.add_report_recipient(${projectId}, 'aditya@corvana.example', null, null, 'Asia/Kolkata')`,
  );
  const { reportId } = await fillReport(tx, { workspaceId: ws.id, projectId });
  await asUser(tx, priya, (as) => as`select public.approve_report(${reportId})`);
  const deliveries = await tx<{ id: string; email: string }[]>`
    select id, email from public.report_deliveries where report_id = ${reportId}`;
  const to = (name: string) => deliveries.find((each) => each.email.startsWith(name))!.id;
  await tx`update public.report_deliveries set state = 'sent', sent_at = now() where id = ${to('meera')}`;
  const note = (kind: EmailEventKind, over: Partial<EmailEvent> = {}) =>
    recordEmailEvent(tx, { kind, delivery: to('meera'), at: AT, detail: null, ...over }, NOW);
  const delivery = async (id = to('meera')) =>
    (await tx<Record<string, unknown>[]>`select * from public.report_deliveries where id = ${id}`)[0]!;
  const readers = () =>
    tx<{ project: string; email: string; paused: string | null; paused_note: string | null }[]>`
      select p.brand_name as project, r.email, r.paused, r.paused_note
      from public.report_recipients r join public.projects p on p.id = r.project_id
      where r.workspace_id = ${ws.id} order by p.brand_name, r.email`;
  return { priya, workspaceId: ws.id, projectId, reportId, to, note, delivery, readers };
}

describe('what the mail service says of a report’s email', () => {
  it('counts opens, and notes when it arrived (F6-11)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { note, delivery } = await start(tx);
      expect(await note('delivered')).toBe('noted');
      expect(await note('delivered', { at: '2026-12-01T03:40:00Z' })).toBe('known');
      expect(await note('opened', { at: '2026-12-01T05:00:00Z' })).toBe('noted');
      expect(await note('opened', { at: '2026-12-01T04:30:00Z' })).toBe('noted');
      expect(await delivery()).toMatchObject({
        state: 'sent',
        delivered_at: new Date(AT),
        opens: 2,
        last_opened_at: new Date('2026-12-01T05:00:00Z'),
      });
    });
  });

  it('pauses an address that bounced in every project of the workspace (F6-14, S13-09)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { note, readers, delivery, to } = await start(tx);
      expect(await note('bounced', { detail: 'Mailbox full' })).toBe('paused');
      expect(await readers()).toEqual([
        {
          project: 'Alder Academy',
          email: 'meera@corvana.example',
          paused: 'bounced',
          paused_note: 'Mailbox full',
        },
        { project: 'Corvana CRM', email: 'aditya@corvana.example', paused: null, paused_note: null },
        {
          project: 'Corvana CRM',
          email: 'meera@corvana.example',
          paused: 'bounced',
          paused_note: 'Mailbox full',
        },
      ]);
      expect((await delivery()).bounced_at).toEqual(new Date(AT));
      // The other reader still gets the report.
      expect((await delivery(to('aditya'))).state).toBe('due');
    });
  });

  it('cancels what was still to go to that address', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, reportId, note } = await start(tx);
      await tx`update public.report_deliveries set state = 'sent', sent_at = coalesce(sent_at, now())`;
      await asUser(tx, priya, (as) => as`select public.resend_report(${reportId})`);
      await note('bounced');
      expect(
        await tx`select email, state from public.report_deliveries where report_id = ${reportId} and round = 2 order by email`,
      ).toEqual([
        { email: 'aditya@corvana.example', state: 'due' },
        { email: 'meera@corvana.example', state: 'cancelled' },
      ]);
    });
  });

  it('does not pause an address again that its agency has seen to', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, note, readers } = await start(tx);
      await note('bounced');
      const [{ id }] = await tx<[{ id: string }]>`
        select id from public.report_recipients where paused = 'bounced' and email = 'meera@corvana.example' limit 1`;
      await asUser(tx, priya, (as) => as`select public.resume_report_recipient(${id})`);
      expect(await note('bounced')).toBe('known');
      expect((await readers()).every((each) => each.paused === null)).toBe(true);
    });
  });

  it('lets a complaint outweigh a bounce and an unsubscription, never the other way', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { note, readers } = await start(tx);
      await tx`update public.report_recipients set paused = 'unsubscribed', paused_at = now()
               where email = 'meera@corvana.example'
                 and project_id in (select id from public.projects where brand_name = 'Alder Academy')`;
      const paused = async () =>
        (await readers()).filter((each) => each.email.startsWith('meera')).map((each) => each.paused);
      await note('bounced');
      expect(await paused()).toEqual(['unsubscribed', 'bounced']);
      expect(await note('complained')).toBe('paused');
      expect(await paused()).toEqual(['complained', 'complained']);
    });
  });

  it('takes back “sent” when the service could not send it after all', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { note, delivery, readers } = await start(tx);
      expect(await note('failed', { detail: 'reached_daily_quota' })).toBe('noted');
      expect(await delivery()).toMatchObject({
        state: 'failed',
        failure: 'reached_daily_quota',
        sent_at: null,
      });
      expect((await readers()).every((each) => each.paused === null)).toBe(true);
    });
  });

  it('leaves alone an email it does not know', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { note } = await start(tx);
      for (const kind of ['delivered', 'opened', 'bounced', 'complained', 'failed'] as const)
        expect(await note(kind, { delivery: '0b5c1d2e-7f3a-4b1c-8d2e-000000000001' }), kind).toBe('unknown');
    });
  });
});

describe('telling the agency of a pause', () => {
  it('names the address, its projects and whom to tell, once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { workspaceId, note, priya } = await start(tx);
      const admin = await createUser(tx, 'anand', { confirmed: true });
      const member = await createUser(tx, 'rohan', { confirmed: true });
      await tx`insert into public.members (workspace_id, user_id, role)
               values (${workspaceId}, ${admin.id}, 'admin'), (${workspaceId}, ${member.id}, 'member')`;
      expect(await claimPauses(tx, NOW)).toEqual([]);
      await note('bounced', { detail: 'Mailbox full' });
      const pauses = await claimPauses(tx, NOW);
      expect(pauses).toEqual([
        {
          workspaceId,
          workspaceName: 'Northlight Digital',
          email: 'meera@corvana.example',
          reason: 'bounced',
          note: 'Mailbox full',
          pausedAt: NOW,
          projects: [
            { id: expect.any(String) as string, name: 'Alder Academy' },
            { id: expect.any(String) as string, name: 'Corvana CRM' },
          ],
          tell: [
            { userId: priya.id, email: priya.email },
            { userId: admin.id, email: admin.email },
          ],
        },
      ]);
      expect(await claimPauses(tx, NOW)).toEqual([]);
    });
  });

  it('comes back when its notice could not be sent', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { note } = await start(tx);
      await note('complained');
      const [pause] = await claimPauses(tx, NOW);
      await releasePause(tx, pause!, NOW);
      expect(await claimPauses(tx, new Date(NOW.getTime() + 60_000))).toMatchObject([
        { reason: 'complained', projects: [{ name: 'Alder Academy' }, { name: 'Corvana CRM' }] },
      ]);
    });
  });

  it('says nothing of an address that is off the list, or that unsubscribed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { note, priya } = await start(tx);
      await note('bounced');
      const rows = await tx<{ id: string }[]>`
        select id from public.report_recipients where email = 'meera@corvana.example'`;
      for (const { id } of rows)
        await asUser(tx, priya, (as) => as`select public.remove_report_recipient(${id})`);
      await tx`update public.report_recipients set paused = 'unsubscribed', paused_at = now()
               where email = 'aditya@corvana.example'`;
      expect(await claimPauses(tx, NOW)).toEqual([]);
    });
  });
});
