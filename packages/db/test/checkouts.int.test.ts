import {
  addDays,
  allPrices,
  dayOf,
  financialYear,
  priceOf,
  startOfDay,
  type Currency,
  type Interval,
  type PriceRow,
} from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { claimCheckouts, claimCollecting, claimEndingMandates, claimPages } from '../src/pipeline';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  billWorkspace,
  createUser,
  createWorkspace,
  fillBilling,
  fillGrownQueue,
  fillSeller,
  inRolledBackTransaction,
  openPayments,
  refusal,
  runBeforeTruncate,
  type TestUser,
  type Tx,
} from './support';

// What an Owner may ask to pay for, change and cancel (step 15 sections 4.2, 4.3, 4.5, 4.7 and 4.10; F8-09,
// F8-11, F8-13, F8-17; FD-15), checked in SQL as the Data API runs it. Every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const daysAgo = (n: number) => dayOf(new Date(Date.now() - n * 86_400_000));

/** An Owner whose workspace could pay now: payment is open and its billing details are in. */
async function payer(tx: Tx, type: 'agency' | 'brand' = 'agency', plan: string | null = 'trial') {
  const owner = await createUser(tx, 'owner');
  const { id } = await createWorkspace(tx, owner, type, 'Northlight Digital', plan);
  await openPayments(tx, id);
  return { owner, id };
}

const ask = (
  tx: Tx,
  user: TestUser,
  id: string,
  kind: string,
  plan: string | null = null,
  interval: Interval | null = null,
) =>
  asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`select public.request_checkout(${id}, ${kind}, ${plan}, ${interval}) as id`,
  ).then(([row]) => row!.id);

const checkout = (tx: Tx, id: string) =>
  tx`select * from public.checkouts where id = ${id}`.then(([row]) => row!);

const subscription = (tx: Tx, id: string) =>
  tx`select * from public.subscriptions where workspace_id = ${id}`.then(([row]) => row!);

const actions = (tx: Tx, id: string) =>
  tx<{ action: string }[]>`
    select action from public.audit_log where workspace_id = ${id} order by id desc`.then((rows) =>
    rows.map(({ action }) => action),
  );

const places = (tx: Tx) =>
  tx<{ n: number }[]>`select public.founding_places_left() as n`.then(([row]) => row!.n);

/** The worker opened the page for it. */
const opened = (tx: Tx, id: string, expires = '2 hours') =>
  tx`update public.checkouts
     set state = 'open', price_minor = 999900, collection = 'auto', period_start = now(),
         period_end = now() + interval '1 month', anchor_day = 1, description = 'Agency Starter',
         provider = 'razorpay', mandate_id = ${`sub_${id}`}, url = 'https://rzp.example/i/1', opened_at = now(),
         expires_at = now() + ${expires}::interval
     where id = ${id}`;

describe('billing’s sums in SQL are those of packages/billing', () => {
  it('finds each price as priceOf does', async () => {
    await inTest(async (tx) => {
      const plans = await tx<
        { id: string; price_inr_minor: number; price_usd_minor: number; price_gbp_minor: null }[]
      >`select id, price_inr_minor::int, price_usd_minor::int, price_gbp_minor::int from public.plans`;
      const others = await tx<PriceRow[]>`
        select plan_id, currency, interval, founding, amount_minor::int from public.plan_prices`;
      const prices = allPrices(plans, others);
      for (const { id: plan_id } of plans)
        for (const currency of ['INR', 'USD', 'GBP'] satisfies Currency[])
          for (const interval of ['month', 'year'] satisfies Interval[])
            for (const founding of [false, true]) {
              const [row] = await tx<{ price: number | null }[]>`
                select private.plan_price(${plan_id}, ${currency}, ${interval}, ${founding})::int as price`;
              expect(row!.price, `${plan_id} ${currency} ${interval} ${founding}`).toBe(
                priceOf(prices, { plan_id, currency, interval, founding }),
              );
            }
    });
  });

  it('names the financial year as financialYear does', async () => {
    const days = ['2026-04-01', '2027-03-31', '2027-04-01', '2099-12-31', '2100-01-01'];
    const rows = await sql<{ year: string }[]>`
      select private.financial_year(d.day::date) as year from unnest(${days}::text[]) with ordinality d (day, n)
      order by d.n`;
    expect(rows.map(({ year }) => year)).toEqual(days.map(financialYear));
  });
});

describe('billing details (F8-09, F8-17)', () => {
  const save = (tx: Tx, user: TestUser, id: string, state: string | null, gstin: string | null) =>
    asUser(
      tx,
      user,
      (as) =>
        as`select public.save_billing_details(${id}, ' Northlight Digital LLP ', '4 Example Lane, Pune', ${state}, ${gstin})`,
    );

  it('are the Owner’s to give, with a state in India and a GSTIN if there is one', async () => {
    await inTest(async (tx) => {
      const owner = await createUser(tx, 'owner');
      const { id } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await save(tx, owner, id, '27', ' 27aakfn4821m1zq ');
      const read = () =>
        asUser(
          tx,
          owner,
          (as) =>
            as`select legal_name, state, gstin, gstin_status from public.billing_details where workspace_id = ${id}`,
        ).then(([row]) => ({ ...row }));
      expect(await read()).toEqual({
        legal_name: 'Northlight Digital LLP',
        state: '27',
        gstin: '27AAKFN4821M1ZQ',
        gstin_status: 'unchecked',
      });
      expect((await actions(tx, id))[0]).toBe('billing_details.saved');

      // What a founder found on the portal stands until the number changes.
      await tx`update public.billing_details set gstin_status = 'active' where workspace_id = ${id}`;
      await save(tx, owner, id, '27', '27AAKFN4821M1ZQ');
      expect(await read()).toMatchObject({ gstin_status: 'active' });
      await save(tx, owner, id, '27', null);
      expect(await read()).toMatchObject({ gstin: null, gstin_status: null });
    });
  });

  it('are refused without a state, with a GSTIN of another state or shape, or without a name', async () => {
    await inTest(async (tx) => {
      const owner = await createUser(tx, 'owner');
      const { id } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      expect((await refusal(save(tx, owner, id, null, null))).hint).toBe('billing_state');
      expect((await refusal(save(tx, owner, id, '29', '27AAKFN4821M1ZQ'))).hint).toBe(
        'billing_details_invalid',
      );
      expect((await refusal(save(tx, owner, id, '27', '27AAKFN4821M1'))).hint).toBe(
        'billing_details_invalid',
      );
      const nameless = asUser(
        tx,
        owner,
        (as) => as`select public.save_billing_details(${id}, ' ', 'x', '27')`,
      );
      expect((await refusal(nameless)).hint).toBe('billing_details_invalid');
    });
  });

  it('have no state and no GSTIN abroad, whatever was typed', async () => {
    await inTest(async (tx) => {
      const owner = await createUser(tx, 'owner');
      const { id } = await createWorkspace(tx, owner, 'agency', 'Kettle & Key');
      await tx`update public.workspaces set billing_country = 'GB' where id = ${id}`;
      await save(tx, owner, id, '27', '27AAKFN4821M1ZQ');
      const [row] = await tx`select state, gstin from public.billing_details where workspace_id = ${id}`;
      expect({ ...row }).toEqual({ state: null, gstin: null });
    });
  });

  it('are hidden from an Admin and refused from one (FD-15)', async () => {
    await inTest(async (tx) => {
      const { id } = await payer(tx);
      const admin = await createUser(tx, 'admin');
      await tx`insert into public.members (workspace_id, user_id, role) values (${id}, ${admin.id}, 'admin')`;
      expect((await refusal(save(tx, admin, id, '27', null))).hint).toBe('not_owner');
      const seen = await asUser(tx, admin, (as) => as`select legal_name from public.billing_details`);
      expect(seen).toHaveLength(0);
      const offer = asUser(tx, admin, (as) => as`select * from public.billing_offer(${id})`);
      expect((await refusal(offer)).hint).toBe('not_owner');
    });
  });
});

describe('opening payment', () => {
  it('is a founder’s switch, and asks for our own details first', async () => {
    await inTest(async (tx) => {
      const founder = await createUser(tx, 'founder');
      const other = await createUser(tx, 'other');
      await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
      await tx`delete from public.seller_details`;
      const open = (user: TestUser, on = true) =>
        asUser(tx, user, (as) => as`select public.set_payments_open(${on})`);
      const seller = (user: TestUser, gstin: string) =>
        asUser(
          tx,
          user,
          (as) =>
            as`select public.save_seller_details('Example Software Private Limited', '1 Example Road, Lucknow',
                                                 ${gstin}, '998314', 'billing@example.com')`,
        );
      expect((await refusal(open(founder))).hint).toBe('seller_missing');
      expect((await refusal(seller(founder, 'not a gstin'))).hint).toBe('seller_invalid');
      expect((await refusal(seller(other, '09AAAAA0000A1Z5'))).hint).toBe('not_founder');
      await seller(founder, '09 aaaaa0000a1z5');
      expect((await refusal(open(other))).hint).toBe('not_founder');
      await open(founder);
      const isOpen = (country: string) =>
        tx<{ on: boolean }[]>`select private.payments_open(${country}) as on`.then(([row]) => row!.on);

      // Abroad it also needs this financial year's Letter of Undertaking (F8-10).
      await tx`delete from public.seller_luts`;
      expect([await isOpen('IN'), await isOpen('GB')]).toEqual([true, false]);
      const lut = (user: TestUser, year: string, arn: string) =>
        asUser(tx, user, (as) => as`select public.save_seller_lut(${year}, ${arn})`);
      expect((await refusal(lut(founder, '2026', 'AD0900000000000'))).hint).toBe('lut_invalid');
      expect((await refusal(lut(other, '2026-27', 'AD0900000000000'))).hint).toBe('not_founder');
      await lut(founder, financialYear(dayOf(new Date())), 'ad0900000000000');
      expect([await isOpen('IN'), await isOpen('GB')]).toEqual([true, true]);
      await open(founder, false);
      expect([await isOpen('IN'), await isOpen('GB')]).toEqual([false, false]);
    });
  });
});

describe('asking to pay (sections 4.2 and 4.7)', () => {
  it('files the choice and no amount, once however often it is asked', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const first = await ask(tx, owner, id, 'subscribe', 'starter', 'month');
      expect(await checkout(tx, first)).toMatchObject({
        kind: 'subscribe',
        plan_id: 'starter',
        interval: 'month',
        founding: true,
        currency: 'INR',
        requested_by: owner.id,
        state: 'requested',
        total_minor: null,
        url: null,
      });
      expect(await ask(tx, owner, id, 'subscribe', 'starter', 'month')).toBe(first);
      await opened(tx, first);
      expect(await ask(tx, owner, id, 'subscribe', 'starter', 'month')).toBe(first);
      // A page about to expire is no use to anybody.
      await opened(tx, first, '5 minutes');
      const second = await ask(tx, owner, id, 'subscribe', 'starter', 'month');
      expect(second).not.toBe(first);
      // Another choice takes the place of the one that waits; the open page is the worker's to close.
      const third = await ask(tx, owner, id, 'subscribe', 'starter', 'year');
      expect((await checkout(tx, second)).state).toBe('cancelled');
      expect((await checkout(tx, first)).state).toBe('open');
      expect((await checkout(tx, third)).state).toBe('requested');
      expect((await subscription(tx, id)).plan_id).toBe('trial');
    });
  });

  it('is only the Owner’s, once payment is open and the invoice can be made out to somebody', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const admin = await createUser(tx, 'admin');
      await tx`insert into public.members (workspace_id, user_id, role) values (${id}, ${admin.id}, 'admin')`;
      const hint = async (user = owner) =>
        (await refusal(ask(tx, user, id, 'subscribe', 'starter', 'month'))).hint;
      expect(await hint(admin)).toBe('not_owner');
      await tx`delete from public.billing_details where workspace_id = ${id}`;
      expect(await hint()).toBe('billing_details_missing');
      await tx`delete from public.ops_flags where key = 'payments_open'`;
      expect(await hint()).toBe('payments_closed');
      await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${id})`);
      expect(await hint()).toBe('workspace_unavailable');
    });
  });

  it('sells each kind of workspace its own plans, and none that is not for sale', async () => {
    await inTest(async (tx) => {
      const agency = await payer(tx);
      const brand = await payer(tx, 'brand', null);
      for (const plan of ['brand', 'scale', 'trial', 'free', 'nothing'])
        expect((await refusal(ask(tx, agency.owner, agency.id, 'subscribe', plan, 'month'))).hint, plan).toBe(
          'plan_unavailable',
        );
      expect((await refusal(ask(tx, brand.owner, brand.id, 'subscribe', 'starter', 'month'))).hint).toBe(
        'plan_unavailable',
      );
      // A workspace that has no plan yet pays for its first.
      const id = await ask(tx, brand.owner, brand.id, 'subscribe', 'brand', 'year');
      expect(await checkout(tx, id)).toMatchObject({ plan_id: 'brand', founding: false });
      await tx`update public.workspaces set plan_id = 'scale', plan_ends_at = null where id = ${agency.id}`;
      expect((await refusal(ask(tx, agency.owner, agency.id, 'subscribe', 'starter', 'month'))).hint).toBe(
        'plan_by_deal',
      );
    });
  });

  it('charges in the subscription’s currency when the founders made an exception (section 4.10)', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      await tx`update public.subscriptions set currency = 'USD' where workspace_id = ${id}`;
      const made = await ask(tx, owner, id, 'subscribe', 'growth', 'month');
      expect(await checkout(tx, made)).toMatchObject({ currency: 'USD' });
      const [offer] = await asUser(tx, owner, (as) => as`select * from public.billing_offer(${id})`);
      expect(offer).toMatchObject({ currency: 'USD', payments_open: true, seller_state: '09' });
    });
  });

  it('knows what a paid plan may ask for, and when', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const hint = async (kind: string, plan?: string, interval?: Interval) =>
        (await refusal(ask(tx, owner, id, kind, plan, interval))).hint;
      expect(await hint('upgrade', 'growth', 'month')).toBe('subscription_not_active');

      await billWorkspace(tx, id, { from: daysAgo(5) });
      expect(await hint('subscribe', 'starter', 'month')).toBe('plan_is_paid');
      expect(await hint('renewal')).toBe('nothing_due');
      const upgrade = await ask(tx, owner, id, 'upgrade', 'growth', 'month');
      expect(await checkout(tx, upgrade)).toMatchObject({ kind: 'upgrade', plan_id: 'growth' });
      expect(await checkout(tx, await ask(tx, owner, id, 'method'))).toMatchObject({
        plan_id: 'starter',
        interval: 'month',
      });

      // The bank is being asked for this period's money.
      await tx`update public.subscriptions set paid_until = period_start where workspace_id = ${id}`;
      expect(await hint('upgrade', 'growth', 'month')).toBe('payment_overdue');
      await billWorkspace(tx, id, { status: 'past_due', from: daysAgo(2) });
      expect(await hint('method')).toBe('payment_overdue');
      expect(await checkout(tx, await ask(tx, owner, id, 'renewal'))).toMatchObject({ kind: 'renewal' });

      await billWorkspace(tx, id, { status: 'paused', from: daysAgo(12) });
      expect(await hint('renewal')).toBe('subscription_not_active');
      expect(await checkout(tx, await ask(tx, owner, id, 'subscribe', 'starter', 'month'))).toMatchObject({
        kind: 'subscribe',
      });
    });
  });

  it('pays a renewal ahead of time only where a link pays it, once', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const { end } = await billWorkspace(tx, id, {
        plan: 'growth',
        priceMinor: 2_499_900,
        collection: 'link',
        from: daysAgo(25),
        next: { plan: 'starter', interval: 'month' },
      });
      // What the next period will be on, not what this one is.
      expect(await checkout(tx, await ask(tx, owner, id, 'renewal'))).toMatchObject({ plan_id: 'starter' });
      await tx`update public.subscriptions set paid_until = ${new Date(end.getTime() + 30 * 86_400_000)}
               where workspace_id = ${id}`;
      expect((await refusal(ask(tx, owner, id, 'renewal'))).hint).toBe('renewal_paid');
      expect((await refusal(ask(tx, owner, id, 'upgrade', 'growth', 'year'))).hint).toBe('renewal_paid');
    });
  });

  it('stops at 20 pages in an hour', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      for (let n = 0; n < 20; n += 1)
        await ask(tx, owner, id, 'subscribe', 'starter', n % 2 === 0 ? 'month' : 'year');
      expect((await refusal(ask(tx, owner, id, 'subscribe', 'starter', 'month'))).hint).toBe('checkout_rate');
    });
  });
});

describe('the founding places (F8-11)', () => {
  /** Leaves `free` places, whatever other tests or the seed have taken. */
  const leave = async (tx: Tx, free: number) => {
    await tx`update public.founding_places set workspace_id = null, held_until = null, taken_at = null,
                                               locked_until = null`;
    await tx`update public.founding_places set taken_at = now(), locked_until = '2028-12-25'
             where place > ${free}`;
  };

  it('go to the first 25 agencies, and the 26th pays the list price', async () => {
    await inTest(async (tx) => {
      await leave(tx, 1);
      const first = await payer(tx);
      const second = await payer(tx);
      expect(await places(tx)).toBe(1);
      const held = await ask(tx, first.owner, first.id, 'subscribe', 'starter', 'month');
      expect(await checkout(tx, held)).toMatchObject({ founding: true });
      expect(await places(tx)).toBe(0);
      // The first agency keeps what it holds, whichever plan it looks at.
      const again = await ask(tx, first.owner, first.id, 'subscribe', 'growth', 'year');
      expect(await checkout(tx, again)).toMatchObject({ founding: true });
      const late = await ask(tx, second.owner, second.id, 'subscribe', 'starter', 'month');
      expect(await checkout(tx, late)).toMatchObject({ founding: false });

      // It never paid, so the place is free again.
      await tx`update public.founding_places set held_until = now() - interval '1 minute' where place = 1`;
      expect(await places(tx)).toBe(1);
      const next = await ask(tx, second.owner, second.id, 'subscribe', 'growth', 'month');
      expect(await checkout(tx, next)).toMatchObject({ founding: true });
      const offer = (user: TestUser, id: string) =>
        asUser(tx, user, (as) => as`select founding, founding_left from public.billing_offer(${id})`).then(
          ([row]) => ({ ...row }),
        );
      expect(await offer(first.owner, first.id)).toEqual({ founding: false, founding_left: 0 });
      expect(await offer(second.owner, second.id)).toEqual({ founding: true, founding_left: 0 });
    });
  });

  it('are kept for 24 months by whoever took one, and are gone for good', async () => {
    await inTest(async (tx) => {
      await leave(tx, 1);
      const { owner, id } = await payer(tx);
      await tx`update public.founding_places set workspace_id = ${id}, taken_at = now(),
                                                 locked_until = ${addDays(dayOf(new Date()), 1)}
               where place = 1`;
      const asked = await ask(tx, owner, id, 'subscribe', 'starter', 'month');
      expect(await checkout(tx, asked)).toMatchObject({ founding: true });
      await tx`update public.founding_places set locked_until = ${dayOf(new Date())} where place = 1`;
      const later = await ask(tx, owner, id, 'subscribe', 'starter', 'year');
      expect(await checkout(tx, later)).toMatchObject({ founding: false });
      await tx`delete from public.workspaces where id = ${id}`;
      expect(await places(tx)).toBe(0);
    });
  });

  it('are not for brands, and anybody may know how many are left', async () => {
    await inTest(async (tx) => {
      await leave(tx, 16);
      const { owner, id } = await payer(tx, 'brand', null);
      const made = await ask(tx, owner, id, 'subscribe', 'brand', 'month');
      expect(await checkout(tx, made)).toMatchObject({ founding: false });
      const [offer] = await asUser(tx, owner, (as) => as`select founding from public.billing_offer(${id})`);
      expect(offer!.founding).toBe(false);
      const [left] = await asAnon(tx, (as) => as<{ n: number }[]>`select public.founding_places_left() as n`);
      expect(left!.n).toBe(16);
    });
  });
});

describe('a change that waits for the renewal (F8-13)', () => {
  const change = (tx: Tx, user: TestUser, id: string, plan: string, interval: Interval) =>
    asUser(tx, user, (as) => as`select public.change_plan_at_renewal(${id}, ${plan}, ${interval})`);

  it('is written with its price, and taken back by naming the plan it is on', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      await billWorkspace(tx, id, { plan: 'growth', priceMinor: 2_499_900, collection: 'link' });
      await change(tx, owner, id, 'starter', 'month');
      expect(await subscription(tx, id)).toMatchObject({
        plan_id: 'growth',
        next_plan_id: 'starter',
        next_interval: 'month',
        next_founding: false,
        next_price_minor: '999900',
      });
      await change(tx, owner, id, 'growth', 'month');
      expect(await subscription(tx, id)).toMatchObject({ next_plan_id: null, next_price_minor: null });
      // Nothing was waiting, so nothing is told.
      await change(tx, owner, id, 'growth', 'month');
      expect((await actions(tx, id)).slice(0, 2)).toEqual([
        'subscription.change_dropped',
        'subscription.change_scheduled',
      ]);
    });
  });

  it('keeps the founding price for as long as it is locked', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const today = dayOf(new Date());
      const founding = { plan: 'growth', priceMinor: 1_499_900, collection: 'link' } as const;
      await billWorkspace(tx, id, { ...founding, foundingUntil: addDays(today, 400) });
      await change(tx, owner, id, 'starter', 'month');
      expect(await subscription(tx, id)).toMatchObject({ next_founding: true, next_price_minor: '599900' });
      await billWorkspace(tx, id, { ...founding, foundingUntil: addDays(today, 5) });
      await change(tx, owner, id, 'starter', 'month');
      expect(await subscription(tx, id)).toMatchObject({ next_founding: false, next_price_minor: '999900' });
    });
  });

  it('cannot take back the list price that follows a founding price', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const next = { plan: 'starter', interval: 'month', priceMinor: 999_900 } as const;
      const foundingUntil = addDays(dayOf(new Date()), 5);
      await billWorkspace(tx, id, { priceMinor: 599_900, foundingUntil, next });
      await change(tx, owner, id, 'starter', 'month');
      expect(await subscription(tx, id)).toMatchObject({
        next_plan_id: 'starter',
        next_price_minor: '999900',
      });
      expect(await actions(tx, id)).not.toContain('subscription.change_dropped');
    });
  });

  it('is refused for a plan that is not for sale, cancelled, paid ahead or not paid for at all', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const hint = async (plan = 'starter') => (await refusal(change(tx, owner, id, plan, 'year'))).hint;
      expect(await hint()).toBe('subscription_not_active');
      const { end } = await billWorkspace(tx, id);
      expect(await hint('brand')).toBe('plan_unavailable');
      await tx`update public.subscriptions set paid_until = ${new Date(end.getTime() + 86_400_000)}
               where workspace_id = ${id}`;
      expect(await hint()).toBe('renewal_paid');
      await billWorkspace(tx, id, { cancelled: true });
      expect(await hint()).toBe('subscription_ending');
      const stranger = await createUser(tx, 'stranger');
      expect((await refusal(change(tx, stranger, id, 'starter', 'year'))).hint).toBe('not_owner');
    });
  });
});

describe('cancelling (F8-13)', () => {
  const cancel = (tx: Tx, user: TestUser, id: string, reason: string | null = null) =>
    asUser(tx, user, (as) => as`select public.cancel_subscription(${id}, ${reason})`);
  const keep = (tx: Tx, user: TestUser, id: string) =>
    asUser(tx, user, (as) => as`select public.keep_subscription(${id})`);
  const endsAt = (tx: Tx, id: string) =>
    tx<{ plan_ends_at: Date | null }[]>`select plan_ends_at from public.workspaces where id = ${id}`.then(
      ([row]) => row!.plan_ends_at,
    );

  it('ends the plan when what is paid for runs out, and can be taken back until then', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const { end } = await billWorkspace(tx, id, { next: { plan: 'growth', interval: 'month' } });
      await cancel(tx, owner, id, ' Too expensive ');
      expect(await subscription(tx, id)).toMatchObject({
        status: 'active',
        cancel_at_period_end: true,
        cancel_reason: 'Too expensive',
        next_plan_id: null,
      });
      expect(await endsAt(tx, id)).toEqual(end);
      const [limits] = await tx`select ended from private.plan_limits(${id})`;
      expect(limits!.ended).toBe(false);
      // Twice is once.
      await cancel(tx, owner, id, 'Something else');
      expect((await subscription(tx, id)).cancel_reason).toBe('Too expensive');
      await keep(tx, owner, id);
      expect(await subscription(tx, id)).toMatchObject({ cancel_at_period_end: false, cancel_reason: null });
      expect(await endsAt(tx, id)).toBeNull();
      expect((await refusal(keep(tx, owner, id))).hint).toBe('subscription_not_active');
      expect((await actions(tx, id)).slice(0, 2)).toEqual(['subscription.kept', 'subscription.cancelled']);
    });
  });

  it('runs to the end of a period that was paid ahead of time', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      const { end } = await billWorkspace(tx, id, { from: daysAgo(28), collection: 'link' });
      const paidUntil = startOfDay(addDays(dayOf(end), 30));
      await tx`update public.subscriptions set paid_until = ${paidUntil} where workspace_id = ${id}`;
      await cancel(tx, owner, id);
      expect(await endsAt(tx, id)).toEqual(paidUntil);
      const [period] = await tx<{ period_end: Date }[]>`
        select period_end from private.plan_period(${id}, ${new Date(end.getTime() + 86_400_000)})`;
      expect(period!.period_end.getTime()).toBeGreaterThan(end.getTime());
    });
  });

  it('ends at once when the renewal was not paid', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      await billWorkspace(tx, id, { status: 'past_due', from: daysAgo(3) });
      await cancel(tx, owner, id);
      const row = await subscription(tx, id);
      expect(row).toMatchObject({ status: 'cancelled', cancel_at_period_end: true });
      expect(dayOf(row.closes_at as Date)).toBe(addDays(dayOf(new Date()), 30));
      const [limits] = await tx`select ended from private.plan_limits(${id})`;
      expect(limits!.ended).toBe(true);
      expect((await refusal(keep(tx, owner, id))).hint).toBe('subscription_not_active');
      expect((await refusal(cancel(tx, owner, id))).hint).toBe('subscription_not_active');
    });
  });

  it('is only the Owner’s, and there must be a paid plan', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      expect((await refusal(cancel(tx, owner, id))).hint).toBe('subscription_not_active');
      await billWorkspace(tx, id);
      const stranger = await createUser(tx, 'stranger');
      expect((await refusal(cancel(tx, stranger, id))).hint).toBe('not_owner');
      expect((await refusal(keep(tx, stranger, id))).hint).toBe('not_owner');
    });
  });

  it('comes with asking for the workspace’s deletion, and is not taken back while that stands', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      await billWorkspace(tx, id);
      await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${id})`);
      expect(await subscription(tx, id)).toMatchObject({ cancel_at_period_end: true });
      expect((await refusal(keep(tx, owner, id))).hint).toBe('workspace_unavailable');
      await asUser(tx, owner, (as) => as`select public.cancel_workspace_deletion(${id})`);
      await keep(tx, owner, id);
      expect(await subscription(tx, id)).toMatchObject({ cancel_at_period_end: false });
    });
  });
});

describe('the ledger', () => {
  it('stays as it was made, but for the fee and what was given back', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      await fillBilling(tx, id);
      const refused = async (work: (sp: Tx) => Promise<unknown>) =>
        (await refusal(tx.savepoint((sp) => work(sp)))).hint;
      expect(await refused((sp) => sp`delete from public.payments where workspace_id = ${id}`)).toBe(
        'ledger_kept',
      );
      expect(await runBeforeTruncate(tx, 'payments')).toEqual(['keep_payment']);
      expect(
        await refused(
          (sp) =>
            sp`update public.payments set net_minor = 1, total_minor = 179983 where workspace_id = ${id}`,
        ),
      ).toBe('ledger_kept');
      await tx`update public.payments set fee_currency = 'INR', fee_minor = 41628, fee_tax_minor = 6350,
                                          refunded_minor = 1179882
               where workspace_id = ${id}`;
      // It outlives the workspace, and so does the invoice.
      await tx`delete from public.workspaces where id = ${id}`;
      expect(await tx`select id from public.payments where workspace_id = ${id}`).toHaveLength(1);
      expect(await tx`select id from public.invoices where workspace_id = ${id}`).toHaveLength(1);
      expect(await asUser(tx, owner, (as) => as`select id from public.payments`)).toHaveLength(0);
    });
  });

  it('shows the Owner what was paid, and never the provider’s ids or fees', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await payer(tx);
      await fillBilling(tx, id);
      await asUser(tx, owner, async (as) => {
        const [paid] = await as`select description, total_minor, method_label from public.payments`;
        expect({ ...paid }).toEqual({
          description: 'Agency Starter',
          total_minor: '1179882',
          method_label: 'UPI',
        });
        const [page] = await as`select state, url from public.checkouts`;
        expect(page).toMatchObject({ state: 'done' });
        for (const hidden of [
          'provider_payment_id from public.payments',
          'fee_minor from public.payments',
          'mandate_id from public.checkouts',
          'error from public.checkouts',
          'provider_subscription_id from public.subscriptions',
          'updated_by from public.seller_details',
        ])
          await expect(
            as.savepoint((sp) => sp.unsafe(`select ${hidden}`)),
            hidden,
          ).rejects.toThrow(/permission denied/);
      });
    });
  });

  it('names the company to anybody who is signed in, since every invoice does', async () => {
    await inTest(async (tx) => {
      await fillSeller(tx);
      const anyone = await createUser(tx, 'anyone');
      const [seller] = await asUser(
        tx,
        anyone,
        (as) => as`select legal_name, state from public.seller_details`,
      );
      expect(seller).toMatchObject({ state: '09' });
    });
  });
});

describe('a round of the worker takes no more pages than its limit (SP-08)', () => {
  /** Each in a workspace of its own: one waits, and one is open, for each. */
  const waiting = async (tx: Tx, id: string) => {
    const owner = await createUser(tx, 'owner');
    const { id: workspaceId } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
    await tx`
      insert into public.checkouts (id, workspace_id, kind, plan_id, interval, founding, currency)
      values (${id}, ${workspaceId}, 'subscribe', 'starter', 'month', false, 'INR')`;
  };
  const inTwos = async (ids: string[], claim: () => Promise<{ readonly id: string }[]>) => {
    const round = async () => (await claim()).map(({ id }) => id).sort();
    expect([await round(), await round(), await round(), await round()]).toEqual([
      ids.slice(0, 2),
      ids.slice(2, 4),
      ids.slice(4),
      [],
    ]);
  };

  it('of those to open', async () => {
    await inTest(async (tx) => {
      const ids = await fillGrownQueue(tx, 'checkouts', (id) => waiting(tx, id));
      const now = new Date();
      await inTwos(ids, () => claimCheckouts(tx, now, 2));
      // One whose worker stopped midway is taken again.
      const [first] = await claimCheckouts(tx, new Date(now.getTime() + 3 * 60_000), 1);
      expect(first).toMatchObject({ id: ids[0], attempts: 2 });
    });
  });

  it('of those to look at, and those only when they are due', async () => {
    await inTest(async (tx) => {
      const ids = await fillGrownQueue(tx, 'checkouts', async (id) => {
        await waiting(tx, id);
        await opened(tx, id);
      });
      const now = new Date();
      const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);
      await inTwos(ids, () => claimPages(tx, now, 2));
      expect(await claimPages(tx, later(10), 5)).toEqual([]);
      expect(await claimPages(tx, later(21), 5)).toHaveLength(5);
      // After a quarter of an hour nobody is on it any more, and it is looked at now and then.
      expect(await claimPages(tx, later(16 * 60), 5)).toHaveLength(5);
      expect(await claimPages(tx, later(17 * 60), 5)).toHaveLength(0);
      expect(await claimPages(tx, later(27 * 60), 5)).toHaveLength(5);
      // One that nobody should pay any more is not left that long.
      await tx`update public.workspaces
               set status = 'deletion_scheduled', deletion_requested_at = now(),
                   deletion_scheduled_for = now() + interval '30 days'
               where id = (
                 select workspace_id from public.checkouts where id = ${ids[0]!})`;
      expect(await claimPages(tx, later(29 * 60), 5)).toMatchObject([{ id: ids[0], unwanted: true }]);
    });
  });

  it('of the mandates to stop', async () => {
    await inTest(async (tx) => {
      const ids = await fillGrownQueue(tx, 'checkouts', async (id) => {
        await waiting(tx, id);
        await opened(tx, id);
        await tx`update public.checkouts set state = 'done', settled_at = now(), mandate_state = 'ending'
                 where id = ${id}`;
      });
      const now = new Date();
      const claim = async (at: Date, limit: number) =>
        (await claimEndingMandates(tx, at, limit)).map(({ pageId }) => ({ id: pageId }));
      await inTwos(ids, () => claim(now, 2));
      expect(await claim(new Date(now.getTime() + 60_000), 5)).toHaveLength(5);
    });
  });

  it('of the mandates whose charge is due, and those only while it is', async () => {
    await inTest(async (tx) => {
      const ids = await fillGrownQueue(tx, 'checkouts', async (id) => {
        await waiting(tx, id);
        await opened(tx, id);
        const [row] = await tx<{ workspace_id: string }[]>`
          update public.checkouts set state = 'done', settled_at = now(), mandate_state = 'live'
          where id = ${id} returning workspace_id`;
        // Its period began today, and nothing has been paid for it yet.
        await billWorkspace(tx, row!.workspace_id, { mandate: `sub_${id}` });
        await tx`update public.subscriptions set paid_until = period_start
                 where workspace_id = ${row!.workspace_id}`;
      });
      const now = new Date();
      const claim = async (at: Date, limit: number) =>
        (await claimCollecting(tx, at, limit)).map(({ pageId, ...rest }) => ({ id: pageId, ...rest }));
      await inTwos(ids, () => claim(now, 2));
      const later = new Date(now.getTime() + 10 * 60_000);
      await tx`update public.subscriptions set paid_until = period_end
               where provider_subscription_id <> ${`sub_${ids[0]!}`}`;
      expect(await claim(later, 5)).toEqual([
        { id: ids[0], mandateId: `sub_${ids[0]!}`, ending: false, dueAt: startOfDay(dayOf(now)) },
      ]);
    });
  });
});
