import { addDays, dayOf, LEAST_CHARGE_MINOR, startOfDay } from '@cq/billing';
import {
  asUser,
  billWorkspace,
  createUser,
  DATABASE_URL,
  inRolledBackTransaction,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { DAY_18, FIRST_DAY, HOUR_MS, MINUTE_MS, RENEWAL, start } from './billing-support';

/*
 * From what an Owner asks to pay for to the plan they get (step 15 sections 4.2 and 4.5 to 4.8; F8-09 to
 * F8-14, F8-18), with the real database and a payment provider in memory, whose customer and bank is the
 * test. Every test runs in a transaction that is rolled back.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

describe('a first payment (F8-09)', () => {
  it('opens Razorpay’s page for what the Owner chose, and gives them the plan once it is paid', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, provider, look, read, pay, plan, payments, log, at } = await start(tx, {
        clock: new Date(),
      });
      // As the web app asks for it, in the Owner's own session. Of the trial's audit, nothing stays.
      await tx`insert into public.usage_events (workspace_id, kind, quantity, occurred_at, source)
               values (${workspaceId}, 'audit', 1, now() - interval '1 minute', 'audit:test')`;
      const [asked] = await asUser(
        tx,
        owner,
        (as) =>
          as<
            { id: string }[]
          >`select public.request_checkout(${workspaceId}, 'subscribe', 'starter', 'month') as id`,
      );
      await look();
      const page = await read(asked!.id);
      const today = dayOf(new Date());
      // ₹5,999, the founding price, with 18% IGST: we are in Uttar Pradesh and they in Maharashtra.
      expect(page).toMatchObject({ state: 'open', collection: 'auto', total: 707_882, renews: 707_882 });
      expect(page.url).toBe(`https://rzp.example/i/${page.mandate_id}`);
      expect(page.expires_at.getTime() - Date.now()).toBeGreaterThan(1.9 * HOUR_MS);
      expect([...provider.prices.values()]).toEqual([
        { currency: 'INR', amountMinor: 707_882, interval: 'month', name: 'Agency Starter, a month' },
      ]);
      expect(provider.mandates.get(page.mandate_id!)).toMatchObject({
        reference: page.id,
        from: null,
        upfront: null,
      });
      expect(await plan()).toMatchObject({ plan_id: 'trial', status: 'trialing' });

      at(new Date());
      const payment = await pay(page);
      expect(await plan()).toEqual({
        plan_id: 'starter',
        status: 'active',
        interval: 'month',
        price: 599_900,
        founding: true,
        founding_until: `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`,
        period_start: startOfDay(today),
        period_end: page.period_end,
        paid_until: page.period_end,
        collection: 'auto',
        provider: 'razorpay',
        mandate: page.mandate_id,
        method: 'Visa card ending 4366',
        next: null,
        next_price: null,
        past_due_since: null,
        paused_at: null,
        closes_at: null,
        shown: 'starter',
        plan_ends_at: null,
      });
      expect(await payments()).toEqual([
        {
          id: payment,
          applied: true,
          kind: 'subscribe',
          description: page.description,
          total: 707_882,
          tax: [0, 0, 107_982],
          method: 'Visa card ending 4366',
          fee: expect.any(Number) as number,
        },
      ]);
      expect(await read(page.id)).toMatchObject({ state: 'done', mandate_state: 'live' });
      expect(await log()).toEqual(['started']);
      const [place] = await tx`
        select taken_at is not null as taken, held_until, locked_until::text as locked_until
        from public.founding_places where workspace_id = ${workspaceId}`;
      expect(place).toEqual({
        taken: true,
        held_until: null,
        locked_until: `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`,
      });
      // The trial's audit does not count on the plan that was bought the same day (F8-07).
      const [usage] = await asUser(
        tx,
        owner,
        (as) => as<{ audits_used: number }[]>`select audits_used from public.plan_usage(${workspaceId})`,
      );
      expect(usage!.audits_used).toBe(0);
    });
  });

  it('starts over in dollars when one of us lets an agency in India pay in them (section 4.10)', async () => {
    await inTest(async (tx) => {
      const clock = new Date();
      const { owner, workspaceId, provider, look, read, pay, plan, payments, at } = await start(tx, {
        clock,
      });
      const request = async () => {
        const [asked] = await asUser(
          tx,
          owner,
          (as) =>
            as<
              { id: string }[]
            >`select public.request_checkout(${workspaceId}, 'subscribe', 'starter', 'month') as id`,
        );
        await look();
        return read(asked!.id);
      };
      const rupees = await request();
      expect(rupees).toMatchObject({ state: 'open', total: 707_882 });

      const founder = await createUser(tx, 'founder');
      await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
      await asUser(tx, founder, (as) => as`select public.admin_set_currency(${workspaceId}, 'USD')`);
      at(new Date(clock.getTime() + 2 * MINUTE_MS));
      await look();
      // Nobody can pay the old price any more, here or at Razorpay.
      expect(await read(rupees.id)).toMatchObject({ state: 'expired' });
      expect(await provider.readMandate(rupees.mandate_id!)).toMatchObject({ value: { state: 'ended' } });

      // The founding price of $71.40 with 18% IGST: the tax stays that of a customer in India.
      const dollars = await request();
      expect(dollars).toMatchObject({ state: 'open', collection: 'auto', total: 8_425, renews: 8_425 });
      expect([...provider.prices.values()].at(-1)).toMatchObject({ currency: 'USD', amountMinor: 8_425 });
      await pay(dollars);
      expect(await plan()).toMatchObject({ plan_id: 'starter', status: 'active', price: 7_140 });
      expect(await payments()).toMatchObject([{ total: 8_425, tax: [0, 0, 1_285] }]);
    });
  });

  it('starts the period on the day it is paid, when midnight in India came first', async () => {
    await inTest(async (tx) => {
      const evening = new Date('2026-11-21T18:20:00Z');
      const { ask, pay, plan, payments, at } = await start(tx, { clock: evening });
      const page = await ask('subscribe', 'starter', 'month');
      expect(page.description).toBe('Agency Starter, 21 Nov – 20 Dec 2026');
      at(new Date('2026-11-21T18:40:00Z'));
      await pay(page, 'UPI');
      expect(await plan()).toMatchObject({
        period_start: startOfDay('2026-11-22'),
        paid_until: startOfDay('2026-12-22'),
        method: 'UPI',
      });
      expect((await payments())[0]!.description).toBe('Agency Starter, 22 Nov – 21 Dec 2026');
    });
  });

  it('asks for a payment link above ₹15,000, where a saved method would need approval each time (F8-12)', async () => {
    await inTest(async (tx) => {
      const { workspaceId, provider, ask, pay, plan } = await start(tx);
      const page = await ask('subscribe', 'growth', 'month');
      // ₹24,999 with 18% GST: the requirements' ₹29,498.82.
      expect(page).toMatchObject({ collection: 'link', total: 2_949_882, renews: null, mandate_id: null });
      expect(provider.calls.at(-1)).toMatchObject({
        name: 'openLink',
        about: {
          reference: page.id,
          description: 'Agency Growth, 21 Nov – 20 Dec 2026',
          returnUrl: `https://app.example.com/w/${workspaceId}/billing`,
        },
      });
      await pay(page, 'Net banking');
      expect(await plan()).toMatchObject({
        plan_id: 'growth',
        collection: 'link',
        mandate: null,
        method: 'Net banking',
        paid_until: RENEWAL,
      });
    });
  });

  it('charges dollars abroad, as an export without GST (F8-10)', async () => {
    await inTest(async (tx) => {
      const { ask, pay, plan, payments } = await start(tx, { country: 'US' });
      const page = await ask('subscribe', 'growth', 'month');
      expect(page).toMatchObject({ collection: 'auto', total: 29_900, renews: 29_900 });
      await pay(page);
      expect(await plan()).toMatchObject({ plan_id: 'growth', provider: 'razorpay_international' });
      expect(await payments()).toMatchObject([{ total: 29_900, tax: [0, 0, 0] }]);
    });
  });

  it('keeps the founding price for a payment that took longer than its place was held', async () => {
    await inTest(async (tx) => {
      const { workspaceId, told, ask, pay, plan } = await start(tx);
      const page = await ask('subscribe', 'starter', 'month', { founding: true });
      // Every place is gone by the time they pay.
      await tx`update public.founding_places set taken_at = now(), locked_until = '2028-11-21', held_until = null`;
      const payment = await pay(page);
      expect(await plan()).toMatchObject({
        price: 599_900,
        founding: true,
        founding_until: '2028-11-21',
      });
      expect(told.map(({ subject }) => subject)).toEqual([`founding ${payment}`]);
      const [place] = await tx`select 1 from public.founding_places where workspace_id = ${workspaceId}`;
      expect(place).toBeUndefined();
    });
  });
});

describe('an upgrade, another method, a renewal by link (F8-12, F8-13)', () => {
  it('charges the rest of the period for a bigger plan, and stops the old mandate', async () => {
    await inTest(async (tx) => {
      const { provider, read, ask, pay, plan, payments, log, at, subscribed } = await start(tx);
      const first = await subscribed();
      at(DAY_18);
      const page = await ask('upgrade', 'growth', 'month');
      // Section 5: 12 of 30 days of ₹15,000 is ₹6,000, and ₹7,080 with GST.
      expect(page).toMatchObject({
        total: 708_000,
        collection: 'link',
        description: 'Upgrade from Agency Starter to Agency Growth: 12 of 30 days, until 20 Dec 2026',
      });
      expect(await plan()).toMatchObject({ plan_id: 'starter' });
      await pay(page, 'UPI');
      expect(await plan()).toMatchObject({
        plan_id: 'growth',
        shown: 'growth',
        price: 2_499_900,
        period_start: startOfDay('2026-11-21'),
        period_end: RENEWAL,
        paid_until: RENEWAL,
        collection: 'link',
        mandate: null,
      });
      expect(await read(first.id)).toMatchObject({ mandate_state: 'ended' });
      expect(await provider.readMandate(first.mandate_id!)).toMatchObject({ value: { state: 'ended' } });
      expect((await payments()).map(({ kind, total }) => [kind, total])).toEqual([
        ['subscribe', 1_179_882],
        ['upgrade', 708_000],
      ]);
      expect(await log()).toEqual(['started', 'upgraded']);
    });
  });

  it('takes the difference with the approval of a new mandate, which starts at the renewal', async () => {
    await inTest(async (tx) => {
      const { provider, read, ask, pay, plan, at, subscribed } = await start(tx, { country: 'US' });
      const first = await subscribed();
      at(DAY_18);
      const page = await ask('upgrade', 'growth', 'month');
      expect(page).toMatchObject({ total: 7_200, renews: 29_900, collection: 'auto' });
      expect(provider.mandates.get(page.mandate_id!)).toMatchObject({
        from: RENEWAL,
        upfront: { currency: 'USD', amountMinor: 7_200, name: page.description },
      });
      await pay(page);
      expect(await plan()).toMatchObject({
        plan_id: 'growth',
        mandate: page.mandate_id,
        paid_until: RENEWAL,
      });
      expect([(await read(first.id)).mandate_state, (await read(page.id)).mandate_state]).toEqual([
        'ended',
        'live',
      ]);
    });
  });

  it('starts a year at once, less what is left of the month', async () => {
    await inTest(async (tx) => {
      const { ask, pay, plan, at, subscribed } = await start(tx, { country: 'US' });
      await subscribed();
      at(DAY_18);
      const page = await ask('upgrade', 'starter', 'year');
      // $1,190 for the year, less 13 of 30 days of $119, today among them: $51.57.
      expect(page).toMatchObject({ total: 119_000 - 5_157, renews: 119_000 });
      await pay(page);
      expect(await plan()).toMatchObject({
        interval: 'year',
        period_start: startOfDay('2026-12-08'),
        period_end: startOfDay('2027-12-08'),
        paid_until: startOfDay('2027-12-08'),
      });
    });
  });

  it('gives a bigger plan without a page when nothing is left to charge for it', async () => {
    await inTest(async (tx) => {
      const { provider, read, ask, plan, at, subscribed } = await start(tx);
      const first = await subscribed();
      // The last evening of the period. What is left of it costs less than a payment may be.
      at(new Date(RENEWAL.getTime() - 40 * MINUTE_MS));
      await tx`update public.subscriptions set price_minor = 2499800 where plan_id = 'starter'`;
      expect(LEAST_CHARGE_MINOR).toBe(100);
      const calls = provider.calls.length;
      const page = await ask('upgrade', 'growth', 'month');
      expect(page).toMatchObject({ state: 'done', total: null, url: null });
      expect(await plan()).toMatchObject({ plan_id: 'growth', collection: 'link', mandate: null });
      expect(await read(first.id)).toMatchObject({ mandate_state: 'ended' });
      expect(provider.calls.slice(calls).map(({ name }) => name)).toEqual(['endMandate']);
    });
  });

  it('charges nothing for another card, and leaves the plan as it is', async () => {
    await inTest(async (tx) => {
      const { provider, read, ask, pay, plan, payments, log, at, subscribed } = await start(tx);
      const first = await subscribed();
      const before = await plan();
      at(DAY_18);
      const page = await ask('method', 'starter', 'month');
      expect(page).toMatchObject({ total: null, renews: 1_179_882 });
      expect(provider.mandates.get(page.mandate_id!)).toMatchObject({ from: RENEWAL, upfront: null });
      expect(await pay(page, 'UPI')).toBeNull();
      expect(await plan()).toEqual({ ...before, mandate: page.mandate_id, method: 'UPI' });
      expect(await payments()).toHaveLength(1);
      expect(await read(first.id)).toMatchObject({ mandate_state: 'ended' });
      expect(await log()).toEqual(['started', 'method_changed']);
    });
  });

  it('takes the next period by a link that can be paid until tracking would pause', async () => {
    await inTest(async (tx) => {
      const { ask, pay, plan, payments, log, at, subscribed } = await start(tx);
      await subscribed('growth');
      at(new Date('2026-12-14T06:00:00Z'));
      const page = await ask('renewal', 'growth', 'month', { byUs: true });
      expect(page).toMatchObject({
        total: 2_949_882,
        description: 'Agency Growth, 21 Dec 2026 – 20 Jan 2027',
        expires_at: startOfDay('2026-12-29'),
      });
      await pay(page, 'UPI');
      expect(await plan()).toMatchObject({
        status: 'active',
        period_end: RENEWAL,
        paid_until: startOfDay('2027-01-21'),
      });
      expect((await payments()).map(({ kind }) => kind)).toEqual(['subscribe', 'renewal']);
      expect(await log()).toEqual(['started', 'renewed (by itself)']);
    });
  });

  it('gives a late renewal the terms it was paid at, and ends the lateness', async () => {
    await inTest(async (tx) => {
      const { workspaceId, ask, pay, plan, log, at } = await start(tx);
      // Growth ran out on 21 Dec unpaid; from then on Starter was chosen.
      await billWorkspace(tx, workspaceId, {
        plan: 'growth',
        priceMinor: 2_499_900,
        collection: 'link',
        from: '2026-11-21',
        next: { plan: 'starter', interval: 'month' },
      });
      await tx`update public.subscriptions set status = 'past_due', past_due_since = ${RENEWAL}
               where workspace_id = ${workspaceId}`;
      at(new Date('2026-12-23T06:00:00Z'));
      const page = await ask('renewal', 'starter', 'month');
      expect(page).toMatchObject({ total: 1_179_882, collection: 'auto' });
      await pay(page);
      expect(await plan()).toMatchObject({
        plan_id: 'starter',
        status: 'active',
        next: null,
        past_due_since: null,
        period_start: RENEWAL,
        paid_until: startOfDay('2027-01-21'),
        mandate: page.mandate_id,
      });
      expect(await log()).toEqual(['changed (by itself)', 'renewed']);
    });
  });
});

describe('Razorpay’s messages (F8-18)', () => {
  it('renews the plan when a mandate was charged, once however often it is told', async () => {
    await inTest(async (tx) => {
      const { provider, hear, plan, payments, log, at, subscribed } = await start(tx);
      const { mandate_id: mandateId } = await subscribed();
      at(new Date(RENEWAL.getTime() + 2 * HOUR_MS));
      const payment = provider.renew(mandateId!, new Date(RENEWAL.getTime() + HOUR_MS));
      expect(await hear({ mandateId })).toEqual({ outcome: 'followed' });
      expect(await plan()).toMatchObject({
        status: 'active',
        period_start: RENEWAL,
        period_end: startOfDay('2027-01-21'),
        paid_until: startOfDay('2027-01-21'),
      });
      const after = await payments();
      expect(after.at(-1)).toMatchObject({
        id: payment,
        applied: true,
        kind: 'renewal',
        description: 'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
        total: 1_179_882,
      });
      expect(await hear({ mandateId })).toEqual({ outcome: 'known' });
      expect(await hear({ mandateId, id: 'evt_another' })).toEqual({ outcome: 'followed' });
      expect(await payments()).toEqual(after);
      expect(await log()).toEqual(['started', 'renewed (by itself)']);
    });
  });

  it('counts the days from a renewal that failed, and stops counting when it goes through', async () => {
    await inTest(async (tx) => {
      const { provider, hear, plan, log, at, subscribed } = await start(tx);
      const { mandate_id: mandateId } = await subscribed();
      const failed = new Date(RENEWAL.getTime() + 2 * HOUR_MS);
      at(failed);
      provider.fail(mandateId!);
      await hear({ mandateId, type: 'subscription.pending' });
      expect(await plan()).toMatchObject({ status: 'past_due', past_due_since: failed, shown: 'starter' });
      // The second failure does not start the days again.
      at(new Date(failed.getTime() + 24 * HOUR_MS));
      await hear({ mandateId, type: 'subscription.pending', id: 'evt_second' });
      expect(await plan()).toMatchObject({ past_due_since: failed });
      provider.renew(mandateId!, new Date(failed.getTime() + 48 * HOUR_MS));
      at(new Date(failed.getTime() + 48 * HOUR_MS));
      await hear({ mandateId, id: 'evt_third' });
      expect(await plan()).toMatchObject({ status: 'active', past_due_since: null });
      expect(await log()).toEqual(['started', 'payment_failed (by itself)', 'renewed (by itself)']);
    });
  });

  it('takes the money for the period a cancelled plan is in, and for none after it', async () => {
    await inTest(async (tx) => {
      const { workspaceId, provider, told, hear, plan, payments, at, subscribed } = await start(tx);
      const { mandate_id: mandateId } = await subscribed();
      // The period has begun, and the Owner cancels while the bank is still being asked for its price.
      await tx`
        update public.subscriptions
        set period_start = period_end, period_end = ${startOfDay('2027-01-21')}, cancel_at_period_end = true
        where workspace_id = ${workspaceId}`;
      at(new Date(RENEWAL.getTime() + 2 * HOUR_MS));
      provider.renew(mandateId!, RENEWAL);
      await hear({ mandateId });
      expect(await plan()).toMatchObject({ status: 'active', paid_until: startOfDay('2027-01-21') });
      expect(told).toEqual([]);

      at(startOfDay('2027-01-22'));
      const late = provider.renew(mandateId!, startOfDay('2027-01-21'));
      await hear({ mandateId, id: 'evt_late' });
      expect((await payments()).map(({ applied }) => applied)).toEqual([true, true, false]);
      expect(told.map(({ subject }) => subject)).toEqual([late]);
      expect(await plan()).toMatchObject({ paid_until: startOfDay('2027-01-21') });
    });
  });

  it('knows when the customer took a mandate back at their bank', async () => {
    await inTest(async (tx) => {
      const { provider, read, hear, plan, at, subscribed } = await start(tx);
      const page = await subscribed();
      at(DAY_18);
      await provider.endMandate(page.mandate_id!);
      await hear({ mandateId: page.mandate_id, type: 'subscription.cancelled' });
      expect(await plan()).toMatchObject({ status: 'active', mandate: null, paid_until: RENEWAL });
      expect(await read(page.id)).toMatchObject({ mandate_state: 'ended' });
    });
  });

  it('finds a payment by its message before the next look, and passes over what is not ours', async () => {
    await inTest(async (tx) => {
      const { provider, hear, ask, plan, atProvider } = await start(tx);
      const page = await ask('subscribe', 'growth', 'month');
      provider.pay(atProvider(page), FIRST_DAY);
      expect(await hear({ linkId: page.link_id, type: 'payment_link.paid' })).toEqual({
        outcome: 'followed',
      });
      expect(await plan()).toMatchObject({ plan_id: 'growth', status: 'active' });
      const calls = provider.calls.length;
      expect(await hear({ id: 'evt_x', mandateId: 'sub_SomebodyElse' })).toEqual({ outcome: 'nothing' });
      expect(await hear({ id: 'evt_y', type: 'payment.failed', paymentId: 'pay_Failed00' })).toEqual({
        outcome: 'nothing',
      });
      expect(provider.calls).toHaveLength(calls);
    });
  });

  it('comes back to a message while Razorpay cannot say more', async () => {
    await inTest(async (tx) => {
      const { provider, hear, plan, payments, at, subscribed } = await start(tx);
      const { mandate_id: mandateId } = await subscribed();
      at(new Date(RENEWAL.getTime() + 2 * HOUR_MS));
      provider.renew(mandateId!, RENEWAL);
      provider.failure = { ok: false, kind: 'later', error: '503 : busy' };
      await expect(hear({ mandateId })).rejects.toThrow('503');
      provider.failure = null;
      expect(await hear({ mandateId })).toEqual({ outcome: 'followed' });
      expect(await plan()).toMatchObject({ paid_until: startOfDay('2027-01-21') });
      expect(await payments()).toHaveLength(2);
    });
  });
});

describe('money that fits nothing is told to the founders, never forced on a plan', () => {
  it('keeps the plan when a page is paid that no longer fits it', async () => {
    await inTest(async (tx) => {
      const { workspaceId, provider, told, read, ask, plan, payments, look, pay, at } = await start(tx);
      const page = await ask('subscribe', 'starter', 'month');
      // Our team gave them a plan meanwhile.
      await tx`update public.workspaces set plan_id = 'scale', plan_started_at = now() where id = ${workspaceId}`;
      const payment = await pay(page);
      expect(await plan()).toMatchObject({ plan_id: 'scale' });
      expect(await read(page.id)).toMatchObject({
        state: 'failed',
        problem: 'changed',
        mandate_state: 'ended',
      });
      expect(await provider.readMandate(page.mandate_id!)).toMatchObject({ value: { state: 'ended' } });
      expect(await payments()).toMatchObject([{ id: payment, applied: false, total: 1_179_882 }]);
      expect(told).toEqual([
        {
          subject: payment,
          message: `₹11,798.82 was paid for nothing, so it has to go back: payment ${payment}`,
        },
      ]);
      at(new Date(FIRST_DAY.getTime() + HOUR_MS));
      await look();
      expect(told).toHaveLength(1);
    });
  });

  it('records a charge on a mandate that was replaced', async () => {
    await inTest(async (tx) => {
      const { provider, told, read, ask, plan, payments, look, at, subscribed, atProvider } = await start(tx);
      const first = await subscribed();
      at(DAY_18);
      const page = await ask('method', 'starter', 'month');
      provider.pay(atProvider(page), DAY_18);
      // The old one charges once more in the moment before it is stopped.
      const late = provider.renew(first.mandate_id!, DAY_18);
      at(new Date(DAY_18.getTime() + MINUTE_MS));
      await look();
      expect(await plan()).toMatchObject({ mandate: page.mandate_id, paid_until: RENEWAL });
      expect((await payments()).at(-1)).toMatchObject({
        id: late,
        applied: false,
        description: 'Agency Starter: a charge that was not due',
      });
      expect(told.map(({ subject }) => subject)).toEqual([late]);
      expect(await read(first.id)).toMatchObject({ mandate_state: 'ended' });
    });
  });
});

describe('a page that is not used', () => {
  it('makes way for the next one, unless it was paid meanwhile', async () => {
    await inTest(async (tx) => {
      const { provider, read, ask, plan, atProvider } = await start(tx);
      const first = await ask('subscribe', 'starter', 'month');
      const second = await ask('subscribe', 'growth', 'month');
      expect(await read(first.id)).toMatchObject({ state: 'cancelled', mandate_state: null });
      expect(await provider.readMandate(first.mandate_id!)).toMatchObject({ value: { state: 'ended' } });
      expect(second).toMatchObject({ state: 'open' });

      provider.pay(atProvider(second), FIRST_DAY);
      const third = await ask('subscribe', 'starter', 'month');
      expect(third).toMatchObject({ state: 'failed', problem: 'changed' });
      expect(await read(second.id)).toMatchObject({ state: 'done' });
      expect(await plan()).toMatchObject({ plan_id: 'growth' });
    });
  });

  it('is closed when its time is up, and when the workspace is to be deleted', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, provider, read, ask, look, at } = await start(tx);
      const first = await ask('subscribe', 'growth', 'month');
      at(new Date(FIRST_DAY.getTime() + 2 * HOUR_MS));
      await look();
      expect(await read(first.id)).toMatchObject({ state: 'expired' });

      const second = await ask('subscribe', 'starter', 'month');
      await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${workspaceId})`);
      at(new Date(FIRST_DAY.getTime() + 2 * HOUR_MS + 2 * MINUTE_MS));
      await look();
      expect(await read(second.id)).toMatchObject({ state: 'cancelled' });
      expect(await provider.readMandate(second.mandate_id!)).toMatchObject({ value: { state: 'ended' } });
    });
  });

  it('tells the founders of one that was approved with no payment to be found', async () => {
    await inTest(async (tx) => {
      const { provider, told, read, ask, look, at } = await start(tx);
      const page = await ask('subscribe', 'starter', 'month');
      // Razorpay says that it is active, and lists no charge.
      const readMandate = provider.readMandate.bind(provider);
      provider.readMandate = async (id) => {
        const answer = await readMandate(id);
        return answer.ok ? { ...answer, value: { ...answer.value, state: 'active' } } : answer;
      };
      at(new Date(FIRST_DAY.getTime() + MINUTE_MS));
      await look();
      expect(told).toEqual([]);
      // Its time is up, and still it is not closed: it may have been paid.
      at(new Date(FIRST_DAY.getTime() + 3 * HOUR_MS));
      await look();
      expect(await read(page.id)).toMatchObject({ state: 'open' });
      expect(told.map(({ subject }) => subject)).toEqual([`page ${page.id}`]);
    });
  });
});

describe('when Razorpay cannot, or will not', () => {
  it('tries a few times, then says so to whoever waits and to the founders', async () => {
    await inTest(async (tx) => {
      const { provider, told, read, ask, look } = await start(tx);
      provider.failure = { ok: false, kind: 'later', error: 'Razorpay was not reached' };
      const page = await ask('subscribe', 'starter', 'month');
      expect(page).toMatchObject({ state: 'requested', attempts: 1, error: 'Razorpay was not reached' });
      for (let i = 0; i < 3; i += 1) await look();
      expect(await read(page.id)).toMatchObject({ state: 'requested', attempts: 4 });
      expect(told).toEqual([]);
      await look();
      expect(await read(page.id)).toMatchObject({ state: 'failed', problem: 'provider' });
      expect(told).toHaveLength(1);
      expect(told[0]!.message).toContain('Razorpay was not reached');
    });
  });

  it('says at once that the keys are not accepted, or not there', async () => {
    await inTest(async (tx) => {
      const { provider, told, ask } = await start(tx);
      provider.failure = { ok: false, kind: 'login', error: '401 : Authentication failed' };
      expect(await ask('subscribe', 'starter', 'month')).toMatchObject({
        state: 'failed',
        problem: 'provider',
      });
      expect(told).toEqual([
        {
          subject: 'login',
          message: 'Razorpay does not accept our keys, so nobody can pay: 401 : Authentication failed',
        },
      ]);
    });
    await inTest(async (tx) => {
      const { ask, hear } = await start(tx, { keys: false });
      expect(await ask('subscribe', 'starter', 'month')).toMatchObject({
        state: 'failed',
        problem: 'provider',
      });
      await expect(hear({ mandateId: 'sub_Unread00000' })).rejects.toThrow('no keys');
    });
  });

  it('makes a price again that the account does not know', async () => {
    await inTest(async (tx) => {
      const { provider, read, ask, look } = await start(tx);
      await tx`insert into public.provider_prices (plan_id, currency, interval, amount_minor, provider_price_id)
               values ('starter', 'INR', 'month', 1179882, 'plan_OfAnotherAccount')
               on conflict (plan_id, currency, interval, amount_minor)
               do update set provider_price_id = excluded.provider_price_id`;
      const page = await ask('subscribe', 'starter', 'month');
      expect(page).toMatchObject({ state: 'requested' });
      await look();
      expect(await read(page.id)).toMatchObject({ state: 'open' });
      expect(provider.prices.size).toBe(1);
    });
  });

  it('keeps asking for a mandate to be stopped until it is', async () => {
    await inTest(async (tx) => {
      const { provider, read, ask, look, at, subscribed, atProvider } = await start(tx);
      const first = await subscribed();
      at(DAY_18);
      const page = await ask('method', 'starter', 'month');
      provider.pay(atProvider(page), DAY_18);
      const endMandate = provider.endMandate.bind(provider);
      provider.endMandate = () => Promise.resolve({ ok: false, kind: 'later', error: '503 : busy' });
      at(new Date(DAY_18.getTime() + MINUTE_MS));
      await look();
      expect(await read(first.id)).toMatchObject({ mandate_state: 'ending' });
      provider.endMandate = endMandate;
      at(new Date(DAY_18.getTime() + 2 * MINUTE_MS));
      await look();
      expect(await read(first.id)).toMatchObject({ mandate_state: 'ended' });
    });
  });
});

describe('what a plan no longer allows is refused with its reason', () => {
  it('for a smaller plan, for links, and close to the renewal', async () => {
    await inTest(async (tx) => {
      const { ask, at, subscribed } = await start(tx);
      await subscribed('growth');
      at(DAY_18);
      expect(await ask('upgrade', 'starter', 'month')).toMatchObject({ state: 'failed', problem: 'waits' });
      expect(await ask('method', 'growth', 'month')).toMatchObject({ state: 'failed', problem: 'by_link' });
      expect(await ask('subscribe', 'starter', 'month')).toMatchObject({
        state: 'failed',
        problem: 'changed',
      });
      expect(await ask('renewal', 'starter', 'month')).toMatchObject({ state: 'failed', problem: 'changed' });
      at(new Date(RENEWAL.getTime() - 10 * MINUTE_MS));
      expect(await ask('upgrade', 'growth', 'year')).toMatchObject({ state: 'failed', problem: 'changed' });
      expect(addDays('2026-12-20', 1)).toBe(dayOf(RENEWAL));
    });
  });
});
