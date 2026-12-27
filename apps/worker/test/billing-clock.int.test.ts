import { startOfDay } from '@cq/billing';
import { randomUUID } from 'node:crypto';
import { asUser, DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { FIRST_DAY, HOUR_MS, MINUTE_MS, RENEWAL, start } from './billing-support';

/*
 * What days and months do to a paid plan (step 15 sections 4.2 and 4.5 to 4.8; F8-11 to F8-14, F8-18). The
 * plan starts on 21 Nov 2026 and renews on 21 Dec. The worker works a few minutes after each midnight in
 * India and never hears a word from the provider: whatever happened there it finds out by itself.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const STARTER = 1_179_882;
const GROWTH = 2_949_882;
const JANUARY = startOfDay('2027-01-21');
/** A page that has been open for a while is looked at every ten minutes. */
const LOOKED_AT_AGAIN = 10 * MINUTE_MS;

describe('a renewal', () => {
  it('that a mandate pays for moves the plan on, month after month', async () => {
    await inTest(async (tx) => {
      const { provider, until, work, plan, payments, log, told, openPage, subscribed } = await start(tx);
      const { mandate_id: mandate } = await subscribed();
      await until('2026-12-20');
      expect(await plan()).toMatchObject({ status: 'active', period_end: RENEWAL, paid_until: RENEWAL });
      expect(await openPage()).toBeNull();

      // The bank pays a little after midnight, and nobody tells us.
      provider.renew(mandate!, new Date(RENEWAL.getTime() + MINUTE_MS));
      await until('2026-12-21');
      expect(await plan()).toMatchObject({
        status: 'active',
        period_start: RENEWAL,
        period_end: JANUARY,
        paid_until: JANUARY,
        past_due_since: null,
      });
      provider.renew(mandate!, JANUARY);
      await until('2027-01-21');
      expect(await plan()).toMatchObject({ status: 'active', period_start: JANUARY });
      expect((await payments()).map(({ kind, total }) => [kind, total])).toEqual([
        ['subscribe', STARTER],
        ['renewal', STARTER],
        ['renewal', STARTER],
      ]);
      expect(await log()).toEqual(['started', 'renewed (by itself)', 'renewed (by itself)']);
      await work();
      expect(told).toEqual([]);
    });
  });

  it('above ₹15,000 is asked for by a link a week ahead, and paid by it (F8-12)', async () => {
    await inTest(async (tx) => {
      const { until, later, pay, plan, log, openPage, subscribed } = await start(tx);
      const first = await subscribed('growth');
      expect(first).toMatchObject({ link_id: expect.any(String) as string, mandate_id: null });
      await until('2026-12-13');
      expect(await openPage()).toBeNull();
      await until('2026-12-14');
      const page = (await openPage())!;
      expect(page).toMatchObject({
        kind: 'renewal',
        total: GROWTH,
        renews: null,
        period_start: RENEWAL,
        description: 'Agency Growth, 21 Dec 2026 – 20 Jan 2027',
        // It can be paid until tracking would pause.
        expires_at: startOfDay('2026-12-29'),
      });
      await until('2026-12-17');
      expect((await openPage())?.id).toBe(page.id);
      await pay(page, 'UPI');
      await later(LOOKED_AT_AGAIN);
      // The period it paid for has not begun yet.
      expect(await plan()).toMatchObject({ period_end: RENEWAL, paid_until: JANUARY });
      await until('2026-12-30');
      expect(await plan()).toMatchObject({ status: 'active', period_start: RENEWAL, period_end: JANUARY });
      expect(await openPage()).toBeNull();
      expect(await log()).toEqual(['started', 'renewed (by itself)']);
    });
  });

  it('that nobody pays pauses tracking on day 8 and keeps the data for 30 days (F8-14)', async () => {
    await inTest(async (tx) => {
      const { workspaceId, until, plan, log, openPage, read, subscribed } = await start(tx);
      await subscribed('growth');
      const tracks = async () => {
        const [row] = await tx<{ allowed: boolean }[]>`
          select private.plan_allows_tracking(${workspaceId}) as allowed`;
        return row!.allowed;
      };
      await until('2026-12-20');
      const page = (await openPage())!;
      await until('2026-12-21');
      expect(await plan()).toMatchObject({ status: 'past_due', shown: 'growth' });
      await until('2026-12-28');
      expect(await plan()).toMatchObject({ status: 'past_due', paused_at: null, closes_at: null });
      expect(await tracks()).toBe(true);

      await until('2026-12-29');
      expect(await plan()).toMatchObject({ status: 'paused', closes_at: startOfDay('2027-01-28') });
      expect(await tracks()).toBe(false);
      expect(await read(page.id)).toMatchObject({ state: 'expired' });
      await until('2027-01-20');
      expect(await plan()).toMatchObject({ status: 'paused', closes_at: startOfDay('2027-01-28') });
      expect(await openPage()).toBeNull();
      expect(await log()).toEqual(['started', 'payment_failed (by itself)', 'paused (by itself)']);
    });
  });

  it('that is paid late goes on from the day it was due', async () => {
    await inTest(async (tx) => {
      const { until, later, pay, plan, openPage, subscribed } = await start(tx);
      await subscribed('growth');
      await until('2026-12-26');
      expect(await plan()).toMatchObject({ status: 'past_due' });
      await pay((await openPage())!);
      await later(LOOKED_AT_AGAIN);
      expect(await plan()).toMatchObject({
        status: 'active',
        past_due_since: null,
        period_start: RENEWAL,
        paid_until: JANUARY,
      });
    });
  });
});

describe('a mandate that does not pay (section 4.8, F8-14)', () => {
  it('leaves the plan late while the provider tries again, and all is well when it succeeds', async () => {
    await inTest(async (tx) => {
      const { provider, until, plan, log, openPage, subscribed } = await start(tx);
      const { mandate_id: mandate } = await subscribed();
      await until('2026-12-20');
      provider.fail(mandate!);
      await until('2026-12-21');
      expect(await plan()).toMatchObject({ status: 'past_due', mandate });
      await until('2026-12-23');
      // Somebody who wants to pay another way asks for a page; we send out none meanwhile.
      expect(await openPage()).toBeNull();
      provider.renew(mandate!, startOfDay('2026-12-24'));
      await until('2026-12-24');
      expect(await plan()).toMatchObject({ status: 'active', paid_until: JANUARY, mandate });
      expect(await log()).toEqual(['started', 'payment_failed (by itself)', 'renewed (by itself)']);
    });
  });

  it('is stopped once the provider gives up, and the renewal is asked for by a page', async () => {
    await inTest(async (tx) => {
      const { provider, until, later, pay, plan, read, openPage, subscribed, told } = await start(tx);
      const { id, mandate_id: mandate } = await subscribed();
      await until('2026-12-20');
      provider.fail(mandate!);
      await until('2026-12-23');
      provider.fail(mandate!, 'halted');
      await until('2026-12-24');
      expect(await read(id)).toMatchObject({ mandate_state: 'ended' });
      expect(provider.calls.filter(({ name }) => name === 'endMandate')).toHaveLength(1);

      const page = (await openPage())!;
      expect(page).toMatchObject({ kind: 'renewal', total: STARTER, renews: STARTER, period_start: RENEWAL });
      expect(page.expires_at).toEqual(startOfDay('2026-12-29'));
      await until('2026-12-27');
      await pay(page, 'Mastercard card ending 0008');
      await later(LOOKED_AT_AGAIN);
      expect(await plan()).toMatchObject({
        status: 'active',
        paid_until: JANUARY,
        mandate: page.mandate_id,
        method: 'Mastercard card ending 0008',
      });
      expect(told).toEqual([]);
    });
  });

  it('counts as not paid when the provider says nothing for two days', async () => {
    await inTest(async (tx) => {
      const { provider, until, plan, openPage, subscribed } = await start(tx);
      const { mandate_id: mandate } = await subscribed();
      await until('2026-12-22');
      expect(await plan()).toMatchObject({ status: 'active', period_start: RENEWAL, paid_until: RENEWAL });
      await until('2026-12-23');
      expect(await plan()).toMatchObject({ status: 'past_due' });
      // The eight days count from then, and so does the time to pay in.
      provider.fail(mandate!, 'halted');
      await until('2026-12-24');
      expect(await openPage()).toMatchObject({ kind: 'renewal', expires_at: startOfDay('2026-12-31') });
      await until('2026-12-30');
      expect(await plan()).toMatchObject({ status: 'past_due' });
      await until('2026-12-31');
      expect(await plan()).toMatchObject({ status: 'paused', closes_at: startOfDay('2027-01-30') });
    });
  });

  it('is asked for by a page when the customer’s bank took the mandate back', async () => {
    await inTest(async (tx) => {
      const { provider, until, hear, plan, openPage, subscribed } = await start(tx);
      const { mandate_id: mandate } = await subscribed();
      await until('2026-12-10');
      await provider.endMandate(mandate!);
      await hear({ mandateId: mandate });
      expect(await plan()).toMatchObject({ status: 'active', mandate: null });
      await until('2026-12-14');
      expect(await openPage()).toMatchObject({ kind: 'renewal', total: STARTER, renews: STARTER });
    });
  });

  it('that belongs to another account of ours is one for the founders, and no longer one for us', async () => {
    await inTest(async (tx) => {
      const { provider, tick, work, until, plan, told, openPage, at, subscribed } = await start(tx);
      const { mandate_id: mandate } = await subscribed();
      await until('2026-12-20');
      at(new Date(RENEWAL.getTime() + MINUTE_MS));
      provider.failure = { ok: false, kind: 'gone', error: '400 : The id provided does not exist' };
      await tick();
      expect(told.map(({ subject }) => subject)).toEqual([`mandate ${mandate}`]);
      provider.failure = null;
      await work();
      expect(await plan()).toMatchObject({ status: 'past_due', mandate: null });
      expect(await openPage()).toMatchObject({ kind: 'renewal', total: STARTER });
    });
  });

  it('is not held against the customer while the provider cannot be reached', async () => {
    await inTest(async (tx) => {
      const { provider, tick, until, plan, at, subscribed } = await start(tx);
      await subscribed();
      await until('2026-12-20');
      provider.failure = { ok: false, kind: 'later', error: 'Razorpay was not reached' };
      at(startOfDay('2026-12-25'));
      await expect(tick()).rejects.toThrow(/not reached/);
      expect(await plan()).toMatchObject({ status: 'active', period_start: RENEWAL });
    });
  });
});

describe('a change at the renewal (F8-13)', () => {
  const change = (tx: Tx, owner: Parameters<typeof asUser>[1], workspaceId: string, plan: string) =>
    asUser(tx, owner, (as) => as`select public.change_plan_at_renewal(${workspaceId}, ${plan}, 'month')`);

  it('is what the renewal costs, and what the plan becomes on the day', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, until, pay, plan, log, openPage, subscribed } = await start(tx);
      await subscribed('growth');
      await until('2026-12-08');
      await change(tx, owner, workspaceId, 'starter');
      await until('2026-12-14');
      const page = (await openPage())!;
      // Starter is below the limit of an automatic debit, so the page sets up a mandate for the months after.
      expect(page).toMatchObject({ kind: 'renewal', total: STARTER, renews: STARTER, link_id: null });
      await pay(page);
      expect(await plan()).toMatchObject({ plan_id: 'growth', paid_until: JANUARY, next: 'starter' });
      await until('2026-12-21');
      expect(await plan()).toMatchObject({
        plan_id: 'starter',
        shown: 'starter',
        price: 999_900,
        next: null,
        collection: 'auto',
        mandate: page.mandate_id,
      });
      expect(await log()).toEqual([
        'started',
        'change_scheduled',
        'renewed (by itself)',
        'changed (by itself)',
      ]);
    });
  });

  it('takes the place of a page for the old price that was open already', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, until, work, read, openPage, subscribed } = await start(tx);
      await subscribed('growth');
      await until('2026-12-15');
      const old = (await openPage())!;
      expect(old.total).toBe(GROWTH);
      await change(tx, owner, workspaceId, 'starter');
      await until('2026-12-16');
      await work();
      expect(await read(old.id)).toMatchObject({ state: 'cancelled' });
      expect(await openPage()).toMatchObject({ kind: 'renewal', total: STARTER });
    });
  });

  it('sets the list price when the founding one ends, and never charges the old mandate for it', async () => {
    await inTest(async (tx) => {
      const { provider, until, pay, plan, log, read, openPage, subscribed } = await start(tx);
      const { id, mandate_id: mandate } = await subscribed('starter', 'month', { founding: true });
      expect(await plan()).toMatchObject({ price: 599_900, founding: true, founding_until: '2028-11-21' });
      // Its 24 months are over with this period.
      await tx`update public.subscriptions set founding_until = '2026-12-21' where founding`;
      await until('2026-11-22');
      expect(await plan()).toMatchObject({ price: 599_900, next: 'starter', next_price: 999_900 });
      await until('2026-12-17');
      expect(await plan()).toMatchObject({ mandate });
      await until('2026-12-18');
      expect(await read(id)).toMatchObject({ mandate_state: 'ended' });
      expect((await provider.readMandate(mandate!)).ok && (await plan()).mandate).toBeNull();
      const page = (await openPage())!;
      expect(page).toMatchObject({ kind: 'renewal', total: STARTER, renews: STARTER });
      await pay(page);
      await until('2026-12-21');
      expect(await plan()).toMatchObject({
        price: 999_900,
        founding: false,
        founding_until: null,
        next: null,
        paid_until: JANUARY,
      });
      expect(await log()).toEqual(['started', 'founding_ends (by itself)', 'renewed (by itself)']);
    });
  });
});

describe('a plan that was cancelled (F8-13)', () => {
  const cancel = (tx: Tx, owner: Parameters<typeof asUser>[1], workspaceId: string) =>
    asUser(tx, owner, (as) => as`select public.cancel_subscription(${workspaceId}, 'Too expensive')`);
  /** As `keep_subscription` does, which goes by the database's own clock (its tests are in `packages/db`). */
  const keep = (tx: Tx, workspaceId: string) => tx`
    update public.subscriptions set cancel_at_period_end = false, cancel_reason = null
    where workspace_id = ${workspaceId} and status = 'active' and cancel_at_period_end`;

  it('runs to its last day, is charged no more, and keeps its data for 30 days', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, until, plan, read, log, openPage, subscribed } = await start(tx);
      const { id, mandate_id: mandate } = await subscribed();
      await until('2026-12-08');
      await cancel(tx, owner, workspaceId);
      await until('2026-12-17');
      expect(await plan()).toMatchObject({ status: 'active', mandate, plan_ends_at: RENEWAL });
      await until('2026-12-18');
      expect(await read(id)).toMatchObject({ mandate_state: 'ended' });
      await until('2026-12-20');
      expect(await plan()).toMatchObject({ status: 'active', mandate: null });
      await until('2026-12-21');
      expect(await plan()).toMatchObject({
        status: 'cancelled',
        closes_at: startOfDay('2027-01-20'),
        plan_ends_at: RENEWAL,
      });
      expect(await openPage()).toBeNull();
      expect(await log()).toEqual(['started', 'cancelled', 'ended (by itself)']);
    });
  });

  it('goes on as before when that is taken back, by a page if its mandate was stopped by then', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, until, plan, read, openPage, subscribed } = await start(tx);
      const { id, mandate_id: mandate } = await subscribed();
      await until('2026-12-08');
      await cancel(tx, owner, workspaceId);
      await until('2026-12-10');
      await keep(tx, workspaceId);
      await until('2026-12-18');
      expect(await read(id)).toMatchObject({ mandate_state: 'live' });
      expect(await plan()).toMatchObject({ mandate });

      await cancel(tx, owner, workspaceId);
      await until('2026-12-19');
      expect(await plan()).toMatchObject({ mandate: null });
      await keep(tx, workspaceId);
      await until('2026-12-20');
      expect(await openPage()).toMatchObject({ kind: 'renewal', total: STARTER, renews: STARTER });
    });
  });

  it('while the bank is being asked for its next month ends with the bank’s no', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, provider, until, plan, log, read, subscribed } = await start(tx);
      const { id, mandate_id: mandate } = await subscribed();
      await until('2026-12-21');
      expect(await plan()).toMatchObject({ status: 'active', paid_until: RENEWAL });
      await cancel(tx, owner, workspaceId);
      await until('2026-12-22');
      expect(await plan()).toMatchObject({ status: 'active' });
      provider.fail(mandate!);
      await until('2026-12-23');
      expect(await plan()).toMatchObject({ status: 'cancelled', closes_at: startOfDay('2027-01-22') });
      expect(await read(id)).toMatchObject({ mandate_state: 'ended' });
      expect(await log()).toEqual(['started', 'cancelled', 'ended (by itself)']);
    });
  });
});

describe('a renewal’s page that cannot be made', () => {
  it('is tried again after an hour, and the founders hear of it once', async () => {
    await inTest(async (tx) => {
      const { workspaceId, provider, tick, look, until, at, told, openPage, subscribed } = await start(tx);
      await subscribed('growth');
      await until('2026-12-13');
      const asked = async () => {
        const [row] = await tx<{ count: number }[]>`
          select count(*)::int as count from public.checkouts
          where workspace_id = ${workspaceId} and kind = 'renewal'`;
        return row!.count;
      };
      const linkDay = startOfDay('2026-12-14').getTime();
      provider.failure = { ok: false, kind: 'refused', error: '400 BAD_REQUEST_ERROR: not enabled' };
      for (const minutes of [1, 2, 30]) {
        at(new Date(linkDay + minutes * MINUTE_MS));
        await tick();
        await look();
      }
      expect(await asked()).toBe(1);
      expect(told.map(({ subject }) => subject)).toEqual(['open a payment page']);
      provider.failure = null;
      at(new Date(linkDay + HOUR_MS + 2 * MINUTE_MS));
      await tick();
      await look();
      expect(await asked()).toBe(2);
      expect(await openPage()).toMatchObject({ kind: 'renewal', total: GROWTH });
    });
  });
});

describe('the nightly comparison with the provider’s books (section 4.2, F8-18)', () => {
  it('finds nothing when both say the same, and notes that for the founders', async () => {
    await inTest(async (tx) => {
      const { until, reconcile, told, subscribed } = await start(tx);
      await subscribed();
      await until('2026-11-22');
      expect(await reconcile()).toEqual({ mandates: 1, payments: 1, differences: 0 });
      expect(told).toEqual([]);
      const [flag] = await tx`select value from public.ops_flags where key = 'billing_reconciled'`;
      expect(flag).toEqual({ value: { mandates: 1, payments: 1, differences: 0 } });
    });
  });

  it('puts right a renewal that nobody told us of, and a fee that was not known at first', async () => {
    await inTest(async (tx) => {
      const { provider, until, at, reconcile, plan, payments, subscribed } = await start(tx);
      const { mandate_id: mandate } = await subscribed();
      await until('2026-12-20');
      // Charged ahead of its day, so nothing made the worker look.
      provider.renew(mandate!, startOfDay('2026-12-20'));
      provider.readPayment = () => Promise.resolve({ ok: false, kind: 'later', error: 'busy' });
      at(new Date(startOfDay('2026-12-20').getTime() + 3 * HOUR_MS));
      expect(await reconcile()).toMatchObject({ differences: 0 });
      expect(await plan()).toMatchObject({ status: 'active', paid_until: JANUARY });
      const [, renewal] = await payments();
      expect(renewal).toMatchObject({ applied: true, method: 'Razorpay' });
      expect(renewal!.fee).toBeGreaterThan(0);
    });
  });

  it('tells the founders, once, of money that is in one ledger and not in the other', async () => {
    await inTest(async (tx) => {
      const { provider, until, reconcile, payments, told, subscribed } = await start(tx);
      await subscribed();
      const stray = await provider.openLink({
        reference: 'made-by-hand',
        description: 'Something else',
        currency: 'INR',
        amountMinor: 50_000,
        expiresAt: RENEWAL,
        returnUrl: null,
      });
      const unknown = provider.pay(stray.ok ? stray.value.id : '', FIRST_DAY);
      // The token for approving a mandate goes back by itself, so it is no difference.
      const token = await provider.openLink({
        reference: 'token',
        description: 'Token',
        currency: 'INR',
        amountMinor: 500,
        expiresAt: RENEWAL,
        returnUrl: null,
      });
      provider.pay(token.ok ? token.value.id : '', FIRST_DAY);
      const [{ id: refunded } = { id: '' }] = await payments();
      // Half of it went back on their site and is taken into our books, which say of the rest what is wrong.
      provider.refundThere(refunded, 500_000);
      await tx`update public.payments set refunded_minor = 100000 where provider_payment_id = ${refunded}`;
      const lost = 'pay_OursAlone00001';
      await tx`
        insert into public.payments
        select (jsonb_populate_record(p, ${tx.json({
          id: randomUUID(),
          provider_payment_id: lost,
          paid_at: new Date(FIRST_DAY.getTime() + 20 * HOUR_MS).toISOString(),
        })})).*
        from public.payments p where p.provider_payment_id = ${refunded}`;

      await until('2026-11-23');
      expect(await reconcile()).toEqual({ mandates: 1, payments: 2, differences: 3 });
      expect(told).toEqual([
        {
          subject: unknown,
          message: `Razorpay took ₹500.00 in payment ${unknown}, and our books do not have it: look it up there by its note`,
        },
        {
          subject: `refund ${refunded}`,
          message: `Razorpay gave back ₹5,000.00 of payment ${refunded}, and our books say ₹6,000.00`,
        },
        {
          subject: `missing ${lost}`,
          message: `Our books have payment ${lost}, and Razorpay does not know it: The id provided does not exist`,
        },
      ]);
      await reconcile();
      expect(told).toHaveLength(3);

      // A founder gave the stray payment back at Razorpay, and settled what they were told.
      await tx`update public.ops_alerts set resolved_at = now() where kind = 'billing'`;
      provider.refundThere(unknown!, 50_000);
      expect(await reconcile()).toMatchObject({ differences: 2 });
      expect(told.filter(({ subject }) => subject === unknown)).toHaveLength(1);
    });
  });

  it('is done again the next night when the provider could not be reached', async () => {
    await inTest(async (tx) => {
      const { provider, reconcile, told, subscribed } = await start(tx);
      await subscribed();
      provider.failure = { ok: false, kind: 'later', error: 'Razorpay was not reached' };
      await expect(reconcile()).rejects.toThrow();
      expect(told).toEqual([]);
      expect(await tx`select 1 from public.ops_flags where key = 'billing_reconciled'`).toHaveLength(0);
    });
  });

  it('is nothing on a deployment without keys', async () => {
    await inTest(async (tx) => {
      const { reconcile } = await start(tx, { keys: false });
      expect(await reconcile()).toBeNull();
    });
  });
});
