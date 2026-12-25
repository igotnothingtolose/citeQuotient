import { randomUUID } from 'node:crypto';
import { addMonths, allPrices, dayOf, formatPrice, priceOf, startOfDay, type PriceRow } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  billWorkspace,
  createUser,
  createWorkspace,
  inRolledBackTransaction,
  refusal,
  type BilledTerms,
  type TestUser,
  type Tx,
} from './support';

// Step 15's subscription record, prices and billing periods, checked in SQL (F8-07, F8-08, F8-11, F8-14,
// F8-18, F8-20). Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const subscription = (tx: Tx, workspaceId: string) =>
  tx`select * from public.subscriptions where workspace_id = ${workspaceId}`.then(([row]) => row);

const planOf = (tx: Tx, workspaceId: string) =>
  tx<{ plan_id: string | null; plan_started_at: Date | null; plan_ends_at: Date | null }[]>`
    select plan_id, plan_started_at, plan_ends_at from public.workspaces where id = ${workspaceId}`.then(
    ([row]) => ({ ...row! }),
  );

const limits = (tx: Tx, workspaceId: string) =>
  tx`select * from private.plan_limits(${workspaceId})`.then(([row]) => row!);

const tracks = (tx: Tx, workspaceId: string) =>
  tx<{ tracks: boolean }[]>`select private.plan_allows_tracking(${workspaceId}) as tracks`.then(
    ([row]) => row!.tracks,
  );

const usage = (tx: Tx, user: TestUser, workspaceId: string) =>
  asUser(tx, user, (as) => as`select * from public.plan_usage(${workspaceId})`).then(([row]) => row!);

/** The usage period at a moment, as billing days: its first and the one it renews on. */
const periodAt = (tx: Tx, workspaceId: string, at: string) =>
  tx<{ period_start: Date; period_end: Date }[]>`
    select * from private.plan_period(${workspaceId}, ${at}::timestamptz)`.then(([row]) => [
    dayOf(row!.period_start),
    dayOf(row!.period_end),
  ]);

const daysAgo = (n: number) => dayOf(new Date(Date.now() - n * 86_400_000));

describe('annual and founding prices (F8-11, F8-20, section 4.5)', () => {
  const read = async (tx: Tx): Promise<PriceRow[]> => {
    const plans = await tx<
      { id: string; price_inr_minor: number; price_usd_minor: number; price_gbp_minor: null }[]
    >`select id, price_inr_minor::int, price_usd_minor::int, price_gbp_minor::int from public.plans`;
    const others = await tx<PriceRow[]>`
      select plan_id, currency, interval, founding, amount_minor::int from public.plan_prices`;
    return allPrices(plans, others);
  };

  it('are the requirements’ to the last unit', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const prices = await read(tx);
      const price = (
        plan_id: string,
        currency: 'INR' | 'USD',
        interval: 'month' | 'year',
        founding: boolean,
      ) => formatPrice(priceOf(prices, { plan_id, currency, interval, founding })!, currency);
      expect(price('starter', 'INR', 'month', true)).toBe('₹5,999');
      expect(price('starter', 'USD', 'month', true)).toBe('$71.40');
      expect(price('growth', 'INR', 'month', true)).toBe('₹14,999');
      expect(price('growth', 'USD', 'month', true)).toBe('$179.40');
      expect(price('starter', 'INR', 'year', false)).toBe('₹99,990');
      expect(price('growth', 'INR', 'year', false)).toBe('₹2,49,990');
    });
  });

  it('make a year ten months of the same offer, and the founding price 40% off for agencies only', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const prices = await read(tx);
      const yearly = prices.filter((price) => price.interval === 'year');
      expect(yearly).toHaveLength(10);
      for (const year of yearly)
        expect(year.amount_minor, JSON.stringify(year)).toBe(
          priceOf(prices, { ...year, interval: 'month' })! * 10,
        );
      const founding = prices.filter((price) => price.founding && price.interval === 'month');
      expect([...new Set(founding.map((price) => price.plan_id))].sort()).toEqual(['growth', 'starter']);
      for (const offer of founding) {
        const list = priceOf(prices, { ...offer, founding: false })!;
        // To the rupee: ₹5,999 where 60% of ₹9,999 is ₹5,999.40.
        expect(Math.abs(offer.amount_minor - list * 0.6), JSON.stringify(offer)).toBeLessThan(100);
      }
    });
  });

  it('are not sold in pounds yet (G3), and a plan without a row is not sold', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const prices = await read(tx);
      expect(prices.filter((price) => price.currency === 'GBP')).toEqual([]);
      expect(prices.filter((price) => ['free', 'trial', 'pilot', 'scale'].includes(price.plan_id))).toEqual(
        [],
      );
    });
  });

  it('are read by anyone and changed by nobody', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const someone = await createUser(tx, 'someone');
      const count = (as: Tx) => as<{ n: number }[]>`select count(*)::int as n from public.plan_prices`;
      expect((await asAnon(tx, count))[0]!.n).toBe(14);
      expect((await asUser(tx, someone, count))[0]!.n).toBe(14);
      for (const write of [
        (as: Tx) => as`update public.plan_prices set amount_minor = 1`,
        (as: Tx) => as`delete from public.plan_prices`,
      ]) {
        await expect(asUser(tx, someone, write)).rejects.toThrow(/permission denied/);
        await expect(asAnon(tx, write)).rejects.toThrow(/permission denied/);
      }
    });
  });
});

describe('the billing calendar', () => {
  it('is packages/billing’s, in short months and leap years too', async () => {
    const days = ['2026-11-21', '2027-01-31', '2027-02-28', '2028-02-29', '2026-12-31', '2027-04-30'];
    const cases = days.flatMap((day) =>
      [0, 1, 2, 11, 12, 13, 24].flatMap((months) =>
        [Number(day.slice(8)), 31].map((anchor) => ({ day, months, anchor })),
      ),
    );
    const numbered = cases.map((each, n) => ({ ...each, n }));
    const rows = await sql<{ day: string }[]>`
      select private.add_billing_months(c.day, c.months, c.anchor)::text as day
      from jsonb_to_recordset(${sql.json(numbered)}) as c (day date, months integer, anchor integer, n integer)
      order by c.n`;
    expect(rows.map((row) => row.day)).toEqual(
      cases.map(({ day, months, anchor }) => addMonths(day, months, anchor)),
    );
  });

  it('starts its days at midnight in India', async () => {
    for (const at of ['2026-12-20T18:29:59Z', '2026-12-20T18:30:00Z', '2027-06-30T23:59:59Z']) {
      const [row] = await sql<{ day: string; start: Date }[]>`
        select private.billing_day(${at}::timestamptz)::text as day,
               private.start_of_billing_day(private.billing_day(${at}::timestamptz)) as start`;
      expect(row).toEqual({ day: dayOf(new Date(at)), start: startOfDay(dayOf(new Date(at))) });
    }
  });
});

describe('one subscription record per workspace (F8-18)', () => {
  it('follows a plan set without payment: the trial, a pilot, a deal', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner', { confirmed: true, domain: 'northlight.test' });
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', null);
      expect(await subscription(tx, ws.id)).toBeUndefined();

      await asUser(tx, owner, (as) => as`select public.choose_plan(${ws.id}, 'trial')`);
      const trial = await planOf(tx, ws.id);
      expect(await subscription(tx, ws.id)).toMatchObject({
        plan_id: 'trial',
        status: 'trialing',
        currency: 'INR',
        price_minor: null,
        started_at: trial.plan_started_at,
        period_start: trial.plan_started_at,
        period_end: trial.plan_ends_at,
      });

      const founder = await createUser(tx, 'founder', { confirmed: true });
      await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
      await asUser(tx, founder, (as) => as`select public.admin_extend_plan(${ws.id}, 7)`);
      const extended = await planOf(tx, ws.id);
      expect(extended.plan_ends_at!.getTime() - trial.plan_ends_at!.getTime()).toBe(7 * 86_400_000);
      expect(await subscription(tx, ws.id)).toMatchObject({ period_end: extended.plan_ends_at });

      await asUser(
        tx,
        founder,
        (as) => as`select public.admin_set_plan(${ws.id}, 'scale', null, ${as.json({ prompts: 600 })})`,
      );
      expect(await subscription(tx, ws.id)).toMatchObject({
        plan_id: 'scale',
        status: 'active',
        price_minor: null,
        period_start: null,
        period_end: null,
      });
      await tx`update public.workspaces set plan_id = null, plan_started_at = null where id = ${ws.id}`;
      expect(await subscription(tx, ws.id)).toBeUndefined();
    });
  });

  it('pays in the billing country’s currency, and keeps an exception the founders made', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const currency = async (country: string) => {
        const [row] = await tx<{ currency: string }[]>`select private.currency_for(${country}) as currency`;
        return row!.currency;
      };
      expect(await Promise.all(['IN', 'US', 'GB', 'AE'].map(currency))).toEqual(['INR', 'USD', 'USD', 'USD']);
      await tx`update public.plans set price_gbp_minor = 9900 where id = 'starter'`;
      expect(await currency('GB')).toBe('GBP');

      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'starter');
      await tx`update public.subscriptions set currency = 'USD' where workspace_id = ${ws.id}`;
      await tx`update public.workspaces set plan_id = 'growth' where id = ${ws.id}`;
      expect(await subscription(tx, ws.id)).toMatchObject({ plan_id: 'growth', currency: 'USD' });
    });
  });

  it('leads once a plan is paid for: the workspace’s plan and its end follow it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'growth');
      await tx`update public.workspaces set custom_limits = '{"projects": 40}' where id = ${ws.id}`;
      const period = await billWorkspace(tx, ws.id);
      expect(await planOf(tx, ws.id)).toEqual({
        plan_id: 'starter',
        plan_started_at: period.start,
        plan_ends_at: null,
      });
      // Limits that were made for the old plan went with it.
      expect(await limits(tx, ws.id)).toMatchObject({ plan_id: 'starter', projects: 5, ended: false });

      await tx`update public.subscriptions set cancel_at_period_end = true where workspace_id = ${ws.id}`;
      expect(await planOf(tx, ws.id)).toMatchObject({ plan_ends_at: period.end });
      expect(await tracks(tx, ws.id)).toBe(true);
      await tx`update public.subscriptions set cancel_at_period_end = false where workspace_id = ${ws.id}`;
      expect(await planOf(tx, ws.id)).toMatchObject({ plan_ends_at: null });
    });
  });

  it('is not replaced by hand while it is paid for, or the provider would go on charging', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const founder = await createUser(tx, 'founder');
      await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      const move = (plan: string) =>
        asUser(tx, founder, (as) => as`select public.admin_set_plan(${ws.id}, ${plan})`);
      for (const status of ['active', 'past_due'] as const) {
        await billWorkspace(tx, ws.id, { status });
        expect(await refusal(move('growth'))).toMatchObject({ hint: 'plan_is_paid' });
      }
      expect(await subscription(tx, ws.id)).toMatchObject({ plan_id: 'starter', price_minor: '999900' });
      // One that stopped can be: a founder may give a customer who left another month to look.
      await billWorkspace(tx, ws.id, { status: 'cancelled', from: '2026-11-01' });
      await move('pilot');
      expect(await subscription(tx, ws.id)).toMatchObject({
        plan_id: 'pilot',
        status: 'trialing',
        price_minor: null,
        cancel_at_period_end: false,
        closes_at: null,
      });
      expect(await tracks(tx, ws.id)).toBe(true);
    });
  });

  it('pauses the lowest-priority prompts when a smaller plan starts at the renewal (F8-13)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await billWorkspace(tx, ws.id, { plan: 'growth', priceMinor: 2_499_900, collection: 'link' });
      const [project] = await asUser(
        tx,
        owner,
        (as) => as<{ id: string }[]>`
          insert into public.projects (workspace_id, brand_name, market, language)
          values (${ws.id}, 'Corvana', 'IN', 'en') returning id`,
      );
      await tx`
        insert into public.prompts (workspace_id, project_id, text, intent, language, country, schedule, priority_rank)
        select ${ws.id}::uuid, ${project!.id}::uuid, 'question ' || n, 'discovery', 'en', 'IN',
               (case when n <= 2 then 'daily' else 'weekly' end)::public.prompt_schedule, n
        from generate_series(1, 103) n`;
      await tx`update public.subscriptions set plan_id = 'starter', price_minor = 999900 where workspace_id = ${ws.id}`;
      const [counts] = await tx`
        select count(*) filter (where status = 'active')::int as active,
               count(*) filter (where schedule = 'daily')::int as daily,
               array_agg(priority_rank order by priority_rank) filter (where status = 'paused') as paused
        from public.prompts where project_id = ${project!.id}`;
      expect(counts).toEqual({ active: 100, daily: 0, paused: [101, 102, 103] });
    });
  });

  it('is the Owner’s to read, without the provider’s ids, and nobody’s to write', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const admin = await createUser(tx, 'admin');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await tx`insert into public.members (workspace_id, user_id, role) values (${ws.id}, ${admin.id}, 'admin')`;
      await billWorkspace(tx, ws.id);
      const read = (as: Tx) =>
        as`select plan_id, status, price_minor::int as price from public.subscriptions`;
      expect(await asUser(tx, owner, read)).toEqual([
        { plan_id: 'starter', status: 'active', price: 999_900 },
      ]);
      expect(await asUser(tx, admin, read)).toEqual([]);
      for (const refused of [
        (as: Tx) => as`select provider_subscription_id from public.subscriptions`,
        (as: Tx) => as`update public.subscriptions set price_minor = 1`,
        (as: Tx) => as`delete from public.subscriptions`,
      ])
        await expect(asUser(tx, owner, refused)).rejects.toThrow(/permission denied/);
      await expect(asAnon(tx, read)).rejects.toThrow(/permission denied/);
    });
  });
});

describe('usage counts in the billing period (F8-07)', () => {
  it('is the month that is paid for, and moves on by itself when a renewal is late', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await billWorkspace(tx, ws.id, { from: '2027-01-31' });
      expect(await periodAt(tx, ws.id, '2027-01-31T04:00:00Z')).toEqual(['2027-01-31', '2027-02-28']);
      expect(await periodAt(tx, ws.id, '2027-02-27T18:29:59Z')).toEqual(['2027-01-31', '2027-02-28']);
      expect(await periodAt(tx, ws.id, '2027-02-27T18:30:00Z')).toEqual(['2027-02-28', '2027-03-31']);
      expect(await periodAt(tx, ws.id, '2027-04-30T00:00:00Z')).toEqual(['2027-04-30', '2027-05-31']);
      // Renewed on the 28th, it still comes back to the 31st.
      await billWorkspace(tx, ws.id, { from: '2027-02-28', anchor: 31 });
      expect(await periodAt(tx, ws.id, '2027-03-10T00:00:00Z')).toEqual(['2027-02-28', '2027-03-31']);
    });
  });

  it('is month by month within a year paid at once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await billWorkspace(tx, ws.id, { interval: 'year', priceMinor: 9_999_000, from: '2026-11-21' });
      expect(await periodAt(tx, ws.id, '2026-12-08T06:00:00Z')).toEqual(['2026-11-21', '2026-12-21']);
      expect(await periodAt(tx, ws.id, '2027-11-20T06:00:00Z')).toEqual(['2027-10-21', '2027-11-21']);
    });
  });

  it('stays the last one after a plan was cancelled', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await billWorkspace(tx, ws.id, { status: 'cancelled', from: '2026-11-21' });
      expect(await periodAt(tx, ws.id, '2027-01-15T00:00:00Z')).toEqual(['2026-11-21', '2026-12-21']);
    });
  });

  it('counts this period’s audits and answers, and tells every member how the plan stands', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const member = await createUser(tx, 'member');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await tx`insert into public.members (workspace_id, user_id, role) values (${ws.id}, ${member.id}, 'member')`;
      const period = await billWorkspace(tx, ws.id, { from: daysAgo(17), status: 'past_due' });
      const event = (kind: string, quantity: number, at: Date) =>
        tx`insert into public.usage_events (workspace_id, kind, quantity, source, occurred_at)
           values (${ws.id}, ${kind}, ${quantity}, ${`${kind}:${randomUUID()}`}, ${at})`;
      const before = new Date(period.start.getTime() - 1);
      await event('answer', 4_000, period.start);
      await event('answer', 380, new Date());
      await event('answer', 99, before);
      await event('audit', 1, new Date());
      await event('audit', 1, before);
      await event('page_fetch', 5, new Date());
      expect(await usage(tx, member, ws.id)).toMatchObject({
        plan_id: 'starter',
        ended: false,
        audits_used: 1,
        answers_used: 4_380,
        period_start: period.start,
        period_end: period.end,
        status: 'past_due',
        past_due_since: period.start,
        paused_at: null,
        closes_at: null,
      });
    });
  });

  it('tells every member when a cancelled plan stops, and whether a late renewal is still charged (F8-13, F8-14)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const member = await createUser(tx, 'member');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      await tx`insert into public.members (workspace_id, user_id, role) values (${ws.id}, ${member.id}, 'member')`;
      const seen = async (terms: BilledTerms) => {
        const period = await billWorkspace(tx, ws.id, terms);
        return { period, row: await usage(tx, member, ws.id) };
      };
      const goesOn = { cancels_at: null, charged_again: false };
      expect((await seen({})).row).toMatchObject(goesOn);
      const cancelled = await seen({ cancelled: true });
      expect(cancelled.row).toMatchObject({ cancels_at: cancelled.period.end, charged_again: false });
      // A link paid for the next month before the plan was cancelled: it runs until that one is over.
      const ahead = new Date(cancelled.period.end.getTime() + 30 * 86_400_000);
      await tx`update public.subscriptions set paid_until = ${ahead} where workspace_id = ${ws.id}`;
      expect(await usage(tx, member, ws.id)).toMatchObject({ cancels_at: ahead });

      expect((await seen({ status: 'past_due' })).row).toMatchObject({ ...goesOn, charged_again: true });
      expect((await seen({ status: 'past_due', collection: 'link' })).row).toMatchObject(goesOn);
      // What has stopped does not stop again.
      expect((await seen({ status: 'cancelled', from: daysAgo(40) })).row).toMatchObject(goesOn);
      expect((await seen({ status: 'paused', from: daysAgo(8) })).row).toMatchObject(goesOn);
    });
  });
});

describe('a plan that stopped (F8-14, F6-12)', () => {
  it('tracks and adds nothing while paused over a payment or after a cancelled period, and keeps the data', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      const add = (name: string) =>
        asUser(
          tx,
          owner,
          (as) => as`insert into public.projects (workspace_id, brand_name, market, language)
                     values (${ws.id}, ${name}, 'IN', 'en')`,
        );
      await add('Corvana');
      // A renewal that is a few days late stops nothing.
      await billWorkspace(tx, ws.id, { status: 'past_due' });
      expect(await tracks(tx, ws.id)).toBe(true);
      await add('Halvora');
      for (const terms of [
        { status: 'paused', from: daysAgo(8) },
        { status: 'cancelled', from: daysAgo(40) },
      ] as const) {
        await billWorkspace(tx, ws.id, terms);
        expect(await tracks(tx, ws.id), terms.status).toBe(false);
        expect(await refusal(add('Brindle')), terms.status).toMatchObject({ hint: 'plan_ended' });
        expect(await usage(tx, owner, ws.id), terms.status).toMatchObject({
          ended: true,
          status: terms.status,
          projects_used: 2,
          closes_at: expect.any(Date) as unknown,
        });
      }
    });
  });

  it('stops the clients’ links once a cancelled period is over, and not before or for a late payment', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
      const [project] = await tx<{ id: string }[]>`
        insert into public.projects (workspace_id, brand_name, market, language)
        values (${ws.id}, 'Corvana', 'IN', 'en') returning id`;
      const [link] = await tx<{ id: string }[]>`
        select id from private.add_client_link(${ws.id}, ${project!.id}, 'view', 'northlight', null, '{fixes}')`;
      const stopped = async () => {
        const [row] = await tx<{ stopped: boolean }[]>`
          select private.link_stopped(l) as stopped from public.client_links l where l.id = ${link!.id}`;
        return row!.stopped;
      };
      expect(await stopped()).toBe(false);
      await billWorkspace(tx, ws.id, { cancelled: true });
      expect(await stopped()).toBe(false);
      await billWorkspace(tx, ws.id, { status: 'paused', from: daysAgo(8) });
      expect(await stopped()).toBe(false);
      await billWorkspace(tx, ws.id, { status: 'cancelled', from: daysAgo(40) });
      expect(await stopped()).toBe(true);
    });
  });
});
