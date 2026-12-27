import { startOfDay, type Day } from '@cq/billing';
import { asUser, connectSlack, DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { billingClosingJob } from '../src/billing/billing';
import { MINUTE_MS, start } from './billing-support';

/*
 * The end of a workspace (step 15 section 4.8; F8-14, SP-33), from a renewal that failed, or an Owner who asked
 * for it, to the day its data is gone. Each story begins on 21 Nov 2020, years before anything else in the
 * database, so the worker finds no other workspace whose day has come. What is deleted table by table is told
 * in `packages/db`.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const CLOCK = new Date('2020-11-21T06:00:00Z');
const begin = (tx: Tx, country = 'IN') => start(tx, { country, clock: CLOCK });
const minutesInto = (day: Day, minutes: number) => new Date(startOfDay(day).getTime() + minutes * MINUTE_MS);

const isThere = async (tx: Tx, workspaceId: string) =>
  (await tx`select 1 from public.workspaces where id = ${workspaceId}`).length === 1;
const books = async (tx: Tx, workspaceId: string) => {
  const [row] = await tx`
    select (select count(*)::int from public.payments where workspace_id = ${workspaceId}) as payments,
           (select count(*)::int from public.invoices where workspace_id = ${workspaceId}) as invoices`;
  return row;
};

/** The Owner asks for the deletion on `day` of the story: the database's own clock is years ahead of it. */
async function askToDelete(tx: Tx, owner: { id: string; email: string }, workspaceId: string, day: Day) {
  await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${workspaceId})`);
  await tx`
    update public.workspaces
    set deletion_requested_at = ${minutesInto(day, 600)},
        deletion_scheduled_for = ${minutesInto(day, 600)}::timestamptz + interval '30 days'
    where id = ${workspaceId}`;
}

describe('a workspace whose renewal was never paid (F8-14)', () => {
  it('is deleted 30 days after tracking paused, a week after its Owner was told', async () => {
    await inTest(async (tx) => {
      const story = await begin(tx);
      const { owner, workspaceId, provider, closing, inbox, until, at, slackGivenUp } = story;
      const { mandate_id: mandate } = await story.subscribed();
      expect(await story.papers()).toEqual({ issued: 1, printed: 1 });
      await asUser(tx, owner, (as) =>
        connectSlack(as, workspaceId, `T${workspaceId.slice(0, 8).toUpperCase()}`),
      );
      await until('2020-12-20');
      provider.fail(mandate!, 'halted');
      const lines: string[] = [];
      for (const day of ['2020-12-29', '2021-01-20', '2021-01-21', '2021-01-27'] as const) {
        lines.push(...(await inbox(day)));
        expect(await closing()).toEqual({ closed: 0, swept: 0 });
      }
      expect(lines.at(-1)).toBe('01-21: On 28 Jan 2021 your data is deleted');

      at(minutesInto('2021-01-28', 1));
      expect(await closing()).toEqual({ closed: 1, swept: 0 });
      expect(await isThere(tx, workspaceId)).toBe(false);
      expect(await books(tx, workspaceId)).toEqual({ payments: 1, invoices: 1 });
      expect(slackGivenUp).toEqual(['v1.a-box-for-a-token']);
      // Its invoice stays where it is stored, and the worker has nothing more to do for it.
      expect([...story.files.keys()]).toEqual([expect.stringMatching(/^invoices\//)]);
      expect(await closing()).toEqual({ closed: 0, swept: 0 });
      expect(await inbox('2021-02-10')).toEqual([]);
    });
  });

  it('is not deleted while no email about it has arrived', async () => {
    await inTest(async (tx) => {
      const story = await begin(tx);
      const { workspaceId, closing, inbox, post } = story;
      await story.subscribed('growth');
      await story.papers();
      await inbox('2021-01-10');
      post.answer = { ok: false, reason: 'refused', status: 422, code: 'validation_error', waitMs: null };
      await inbox('2021-02-03');
      expect(await closing()).toEqual({ closed: 0, swept: 0 });
      post.answer = { ok: true, id: 'email_1' };
      expect(await inbox('2021-02-10')).toEqual(['02-04: On 11 Feb 2021 your data is deleted']);
      expect(await closing()).toEqual({ closed: 0, swept: 0 });
      await inbox('2021-02-11');
      expect(await closing()).toEqual({ closed: 1, swept: 0 });
      expect(await isThere(tx, workspaceId)).toBe(false);
    });
  });
});

describe('a workspace that its Owner deletes (SP-33)', () => {
  it('goes on their day, once the bank has been told to charge nothing more', async () => {
    await inTest(async (tx) => {
      const story = await begin(tx, 'US');
      const { owner, workspaceId, provider, closing, inbox, look, at } = story;
      // A year in dollars is charged to the card by itself, so there is a mandate for a year.
      const { mandate_id: mandate } = await story.subscribed('starter', 'year');
      await story.papers();
      await inbox('2020-12-10');
      await askToDelete(tx, owner, workspaceId, '2020-12-10');
      expect(await inbox('2021-01-08')).toEqual(['01-02: On 9 Jan 2021 Northlight Digital is deleted']);
      expect(await closing()).toEqual({ closed: 0, swept: 0 });

      at(minutesInto('2021-01-09', 601));
      expect(await closing()).toEqual({ closed: 0, swept: 0 });
      expect(await isThere(tx, workspaceId)).toBe(true);
      const ended = () => provider.calls.filter(({ name }) => name === 'endMandate');
      expect(ended()).toEqual([]);
      expect(await look()).toMatchObject({ stopped: 1 });
      expect(ended()).toEqual([{ name: 'endMandate', about: mandate }]);
      expect(await closing()).toEqual({ closed: 1, swept: 0 });
      expect(await isThere(tx, workspaceId)).toBe(false);
      expect(await books(tx, workspaceId)).toEqual({ payments: 1, invoices: 1 });
    });
  });

  it('is gone even where Slack’s tokens cannot be opened', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, deps, at } = await begin(tx);
      await asUser(tx, owner, (as) =>
        connectSlack(as, workspaceId, `T${workspaceId.slice(0, 8).toUpperCase()}`),
      );
      await askToDelete(tx, owner, workspaceId, '2020-11-21');
      const said: string[] = [];
      const closing = billingClosingJob({
        ...deps,
        giveUpSlack: null,
        log: { info: () => undefined, warn: (line: string) => said.push(line) },
      });
      at(minutesInto('2020-12-22', 0));
      expect(await closing()).toEqual({ closed: 1, swept: 0 });
      expect(await isThere(tx, workspaceId)).toBe(false);
      expect(said).toEqual([
        `billing: Slack did not take back the token of the deleted workspace ${workspaceId}`,
      ]);
    });
  });
});
