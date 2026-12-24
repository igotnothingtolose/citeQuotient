import { MemoryRawStore } from '@cq/adapters';
import type { EmailEvent } from '@cq/core';
import {
  DATABASE_URL,
  createUser,
  createWorkspace,
  fillReports,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from '@cq/db/testing';
import type { EmailMessage, SendOutcome } from '@cq/emails/transport';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { NO_MODELS } from '../src/extract/project';
import type { ReportDeps } from '../src/reports/deps';
import { mailer } from '../src/reports/mailer';
import { noteEmailEvent } from '../src/reports/pauses';
import { reportsJob } from '../src/reports/reports';

// What comes back about a report's emails, through the worker (step 13), with a stand-in for the mail
// service, the local Supabase database, and every test in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOW = new Date('2026-12-01T04:00:00.000Z');
const MINUTE_MS = 60_000;
const GONE: SendOutcome = { ok: true, id: 'email-1' };
const AWAY: SendOutcome = { ok: false, reason: 'later', status: 503, code: null, waitMs: null };
const REFUSED: SendOutcome = {
  ok: false,
  reason: 'refused',
  status: 422,
  code: 'validation_error',
  waitMs: null,
};

/** An agency whose client's November report went to its marketing head. */
async function start(tx: Tx, options: { readonly answers?: SendOutcome[]; readonly mail?: boolean } = {}) {
  // What other suites commit from here on stays out of this transaction's sight.
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.report_recipients set told_at = now() where paused is not null and told_at is null`;
  await tx`update public.projects set status = 'archived' where status <> 'archived'`;
  const priya = await createUser(tx, 'priya', { confirmed: true });
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const { projectId } = await fillWorkspace(tx, priya, ws.id, { invite: false });
  const { reportId } = await fillReports(tx, priya, { workspaceId: ws.id, projectId });
  const [delivery] = await tx<{ id: string }[]>`
    update public.report_deliveries set state = 'sent', sent_at = now() where report_id = ${reportId} returning id`;

  let now = NOW;
  const sent: { message: EmailMessage; key: string }[] = [];
  const answers = [...(options.answers ?? [])];
  const deps: ReportDeps = {
    db: tx,
    models: NO_MODELS,
    files: new MemoryRawStore(),
    print: null,
    mail:
      options.mail === false
        ? null
        : mailer(
            (message, key) => {
              sent.push({ message, key });
              return Promise.resolve(answers.shift() ?? GONE);
            },
            () => now,
          ),
    appUrl: 'https://app.example.com',
    product: { name: 'CiteQuotient' },
    now: () => now,
    log: { info: () => undefined, warn: () => undefined },
  };
  const event = (kind: EmailEvent['kind'], detail: string | null = null) =>
    noteEmailEvent(deps, { kind, delivery: delivery!.id, at: '2026-12-01T03:31:07Z', detail });
  return {
    priya,
    workspaceId: ws.id,
    projectId,
    deps,
    sent,
    event,
    look: reportsJob(deps),
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('an address whose report comes back (F6-14, step 13 section 4.9)', () => {
  it('is paused, and its agency is emailed once, with the way to the Reports page', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, workspaceId, projectId, event, look, sent } = await start(tx);
      expect(await event('bounced', '550 5.1.1 User unknown')).toEqual({ outcome: 'paused' });
      expect(await look()).toMatchObject({ told: 1 });
      expect(await look()).toMatchObject({ told: 0 });
      expect(sent).toHaveLength(1);
      const { message, key } = sent[0]!;
      expect(message).toMatchObject({
        to: priya.email,
        subject: 'Reports to meera@corvana.example came back: we paused them',
      });
      // Ours, to the people who have the account: no agency's name, no reply-to of theirs.
      expect(message.fromName).toBeUndefined();
      expect(message.text).toContain('550 5.1.1 User unknown');
      expect(message.text).toContain(
        `https://app.example.com/w/${workspaceId}/projects/${projectId}/reports`,
      );
      expect(key.length).toBeLessThan(256);
      expect(key).not.toContain('corvana');
    });
  });

  it('is told of again until the notice has gone, under the same key', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { event, look, sent, later } = await start(tx, { answers: [AWAY] });
      await event('complained');
      expect(await look()).toMatchObject({ told: 0 });
      // The service is left alone for a minute, and nothing is claimed meanwhile.
      expect(await look()).toMatchObject({ told: 0 });
      expect(sent).toHaveLength(1);
      later(MINUTE_MS);
      expect(await look()).toMatchObject({ told: 1 });
      expect(sent).toHaveLength(2);
      expect(sent[1]!.key).toBe(sent[0]!.key);
      expect(sent[1]!.message.subject).toContain('marked a report as spam');
    });
  });

  it('is not told of again when the notice itself is refused', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { event, look, sent } = await start(tx, { answers: [REFUSED] });
      await event('bounced');
      expect(await look()).toMatchObject({ told: 1 });
      expect(await look()).toMatchObject({ told: 0 });
      expect(sent).toHaveLength(1);
    });
  });

  it('waits for a deployment that can send email', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { event, look } = await start(tx, { mail: false });
      await event('bounced');
      expect(await look()).toMatchObject({ told: 0 });
      const [row] = await tx<{ waiting: boolean }[]>`
        select told_at is null as waiting from public.report_recipients where paused = 'bounced' and removed_at is null`;
      expect(row).toEqual({ waiting: true });
    });
  });

  it('has nothing to tell after an open or a delivery', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { event, look, sent } = await start(tx);
      expect(await event('delivered')).toEqual({ outcome: 'noted' });
      expect(await event('opened')).toEqual({ outcome: 'noted' });
      await look();
      expect(sent).toEqual([]);
    });
  });
});
