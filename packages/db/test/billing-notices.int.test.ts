import { randomUUID } from 'node:crypto';
import { startOfDay, type Day } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claimBillingNotice,
  fileBillingNotices,
  loseBillingNotice,
  noteBillingNoticeSent,
} from '../src/pipeline';
import {
  DATABASE_URL,
  billWorkspace,
  createUser,
  createWorkspace,
  fillGrownQueue,
  inRolledBackTransaction,
  openPayments,
  type BilledTerms,
  type Tx,
} from './support';

// Which emails about plans wait, and what became of them (step 15; F8-11 to F8-14, SP-33). The plans are of
// 2020, years before any other in the database, so nothing else is due by these clocks. What the emails say and
// when is told in `packages/billing`; the worker's tests follow whole stories. Every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

/** Three days before the renewal of 21 Dec 2020: its reminder is due. */
const REMINDER: Day = '2020-12-18';
const at = (day: Day, hours: number) => new Date(startOfDay(day).getTime() + hours * 3_600_000);

/** An agency whose renewal of 21 Dec 2020 a link pays: nothing charges it by itself. */
async function customer(tx: Tx, country = 'IN', terms: BilledTerms = {}) {
  const owner = await createUser(tx, 'owner');
  const { id } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'trial');
  await tx`update public.workspaces set billing_country = ${country} where id = ${id}`;
  await openPayments(tx, id, at(REMINDER, 0));
  await billWorkspace(tx, id, {
    plan: 'growth',
    priceMinor: 2_499_900,
    collection: 'link',
    from: '2020-11-21',
    ...terms,
  });
  return { owner, id };
}

const noticesOf = async (tx: Tx, workspaceId: string) => [
  ...(await tx<{ kind: string; about: string; state: string; due_at: Date; attempts: number }[]>`
    select kind, about, state, due_at, attempts::int as attempts from public.billing_notices
    where workspace_id = ${workspaceId} order by created_at, kind`),
];

describe('an email about a plan', () => {
  it('is filed once for its occasion, to go by day where the workspace is billed', async () => {
    await inTest(async (tx) => {
      const india = await customer(tx);
      const states = await customer(tx, 'US', { currency: 'USD', priceMinor: 29_900 });
      // Midnight in India is early afternoon in New York.
      const midnight = at(REMINDER, 0);
      for (const minutes of [0, 1, 60])
        await fileBillingNotices(tx, new Date(midnight.getTime() + minutes * 60_000));
      const reminder = { kind: 'reminder', about: '2020-12-21', state: 'due', attempts: 0 };
      expect(await noticesOf(tx, india.id)).toEqual([{ ...reminder, due_at: at(REMINDER, 9) }]);
      expect(await noticesOf(tx, states.id)).toEqual([{ ...reminder, due_at: midnight }]);
    });
  });

  it('is given with the Owner’s address, and ours to answer to', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await customer(tx);
      // An Admin runs the workspace too, and hears nothing of what it costs.
      const admin = await createUser(tx, 'admin');
      await tx`insert into public.members (workspace_id, user_id, role) values (${id}, ${admin.id}, 'admin')`;
      await fileBillingNotices(tx, at(REMINDER, 9));
      const notice = (await claimBillingNotice(tx, at(REMINDER, 9)))!;
      expect(notice).toMatchObject({
        workspaceId: id,
        kind: 'reminder',
        to: owner.email,
        replyTo: 'billing@example.com',
        pageUrl: null,
        state: { workspace: 'Northlight Digital', deletion: null, plan: { name: 'Agency Growth' } },
      });
      await noteBillingNoticeSent(tx, notice.id, at(REMINDER, 9));
      await fileBillingNotices(tx, at(REMINDER, 10));
      expect(await noticesOf(tx, id)).toMatchObject([{ state: 'sent', attempts: 1 }]);
      expect(await claimBillingNotice(tx, at(REMINDER, 10))).toBeNull();
    });
  });

  it('is one worker’s for ten minutes, and then the next one’s', async () => {
    await inTest(async (tx) => {
      const { id } = await customer(tx);
      await fileBillingNotices(tx, at(REMINDER, 9));
      const minute = (minutes: number) => new Date(at(REMINDER, 9).getTime() + minutes * 60_000);
      const first = await claimBillingNotice(tx, minute(0));
      expect(first).not.toBeNull();
      expect(await claimBillingNotice(tx, minute(9))).toBeNull();
      expect((await claimBillingNotice(tx, minute(10)))?.id).toBe(first!.id);
      expect(await noticesOf(tx, id)).toMatchObject([{ state: 'due', attempts: 2 }]);
    });
  });

  it('is taken one at a time, however few rows Postgres expects', async () => {
    await inTest(async (tx) => {
      const ids = await fillGrownQueue(tx, 'billing_notices', async (id) => {
        const { id: workspaceId } = await customer(tx);
        await tx`insert into public.billing_notices (id, workspace_id, kind, about, due_at)
                 values (${id}, ${workspaceId}, 'reminder', '2020-12-21', ${at(REMINDER, 9)})`;
      });
      expect((await claimBillingNotice(tx, at(REMINDER, 9)))?.id).toBe(ids[0]);
      const claimed = await tx`select id from public.billing_notices where claimed_at is not null`;
      expect(claimed).toHaveLength(1);
      expect((await claimBillingNotice(tx, at(REMINDER, 9)))?.id).toBe(ids[1]);
    });
  });

  it('that is overtaken is taken off, and the next one is given', async () => {
    await inTest(async (tx) => {
      const paid = await customer(tx);
      const late = await customer(tx);
      await fileBillingNotices(tx, at(REMINDER, 9));
      await tx`update public.billing_notices set due_at = ${at(REMINDER, 8)} where workspace_id = ${paid.id}`;
      await tx`update public.subscriptions set paid_until = '2021-01-20T18:30:00Z' where workspace_id = ${paid.id}`;
      expect((await claimBillingNotice(tx, at(REMINDER, 9)))?.workspaceId).toBe(late.id);
      expect(await noticesOf(tx, paid.id)).toEqual([]);
      // Were it due once more, it would be filed once more.
      await tx`update public.subscriptions set paid_until = period_end where workspace_id = ${paid.id}`;
      await fileBillingNotices(tx, at(REMINDER, 10));
      expect(await noticesOf(tx, paid.id)).toMatchObject([{ kind: 'reminder', state: 'due' }]);
    });
  });
});

describe('an email that did not arrive', () => {
  it('is lost once, whether it was refused or came back', async () => {
    await inTest(async (tx) => {
      const { id } = await customer(tx);
      await fileBillingNotices(tx, at(REMINDER, 9));
      const notice = (await claimBillingNotice(tx, at(REMINDER, 9)))!;
      await noteBillingNoticeSent(tx, notice.id, at(REMINDER, 9));
      expect(await loseBillingNotice(tx, notice.id, 'x'.repeat(400))).toBe(id);
      expect(await loseBillingNotice(tx, notice.id, 'again')).toBeNull();
      expect(await loseBillingNotice(tx, randomUUID(), 'not one of these')).toBeNull();
      const [row] =
        await tx`select state, sent_at, failure from public.billing_notices where id = ${notice.id}`;
      expect(row).toEqual({ state: 'failed', sent_at: null, failure: 'x'.repeat(300) });
      // Its occasion is over; the others are told of in their turn.
      await fileBillingNotices(tx, at('2020-12-20', 9));
      expect(await noticesOf(tx, id)).toMatchObject([{ kind: 'reminder', state: 'failed' }]);
    });
  });

  it('is due again after a week when it is the last word before a deletion (SP-33)', async () => {
    await inTest(async (tx) => {
      const { id } = await customer(tx, 'IN', { status: 'cancelled' });
      // Its plan ended on 21 Dec 2020, so its data is kept until 20 Jan 2021.
      const day: Day = '2021-01-13';
      await fileBillingNotices(tx, at(day, 9));
      const closing = { kind: 'closing', about: '2021-01-20' };
      const notice = (await claimBillingNotice(tx, at(day, 9)))!;
      expect(notice).toMatchObject(closing);
      await loseBillingNotice(tx, notice.id, 'It came back.');
      await fileBillingNotices(tx, at('2021-01-20', 8));
      expect(await noticesOf(tx, id)).toMatchObject([{ ...closing, state: 'failed' }]);
      await fileBillingNotices(tx, at('2021-01-20', 9));
      expect(await noticesOf(tx, id)).toEqual([
        { ...closing, state: 'due', due_at: at('2021-01-20', 9), attempts: 0 },
      ]);
      const again = (await claimBillingNotice(tx, at('2021-01-20', 9)))!;
      expect(again.id).toBe(notice.id);
      await noteBillingNoticeSent(tx, again.id, at('2021-01-20', 9));
      await fileBillingNotices(tx, at('2021-02-10', 9));
      expect(await noticesOf(tx, id)).toMatchObject([{ ...closing, state: 'sent' }]);
    });
  });
});

it('goes with its workspace', async () => {
  await inTest(async (tx) => {
    const { id } = await customer(tx);
    await fileBillingNotices(tx, at(REMINDER, 9));
    await tx`delete from public.workspaces where id = ${id}`;
    expect(await noticesOf(tx, id)).toEqual([]);
  });
});
