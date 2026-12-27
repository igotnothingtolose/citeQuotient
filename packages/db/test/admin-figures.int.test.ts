import { randomUUID } from 'node:crypto';
import { addDays, dayOf, startOfDay, taxOn } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  failTasks,
  markPosted,
  openCheck,
  requestRuns,
  retryAfterSearchError,
  storeAnswer,
  type CollectTarget,
} from '../src/pipeline';
import { ledgerOn } from './ledger';
import {
  DATABASE_URL,
  asUser,
  billWorkspace,
  createUser,
  createWorkspace,
  fillWorkspace,
  inRolledBackTransaction,
  refusal,
  sha256Hex,
  type TestUser,
  type Tx,
} from './support';

// How the business does, as the founders see it on /admin (step 15 sections 4.1 and 4.9; F8-07, F8-16, F8-21),
// checked in SQL as the Data API runs it. In a year far ahead, where no other test has costs or payments, and
// every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const inTest = (work: (tx: Tx) => Promise<void>) =>
  inRolledBackTransaction(sql, async (tx) => {
    // The other suites sign people up meanwhile.
    await tx`set transaction isolation level repeatable read`;
    await work(tx);
  });

/** The 1st of December 2065 in India, and ten days later: how far the month has got. */
const MONTH = startOfDay('2065-12-01');
const NOW = startOfDay('2065-12-11');
const { paid, customer, later } = ledgerOn('2065-11-21');

async function founder(tx: Tx): Promise<TestUser> {
  const user = await createUser(tx, 'founder');
  await tx`insert into public.platform_admins (user_id) values (${user.id})`;
  return user;
}

const asked = async (tx: Tx, user: TestUser, query: (as: Tx) => postgres.PendingQuery<postgres.Row[]>) =>
  (await asUser(tx, user, query)).map((row) => ({ ...row }));

describe('what each account cost us (section 4.1)', () => {
  const QUESTION = 'which crm do the figures of the founders ask about';

  /** A workspace that asks ChatGPT the question three times. */
  async function asking(tx: Tx, name: string, plan: string | null) {
    const user = await createUser(tx, name);
    const { id: workspaceId } = await createWorkspace(tx, user, 'agency', `${name} agency`, plan);
    const { projectId, promptId } = await fillWorkspace(tx, user, workspaceId, { invite: false });
    const checkId = await openCheck(tx, {
      workspaceId,
      projectId,
      promptVersionId: promptId,
      scheduledFor: MONTH,
      runsExpected: 3,
    });
    await requestRuns(
      tx,
      [1, 2, 3].map((runIndex) => ({
        workspaceId,
        projectId,
        promptVersionId: promptId,
        checkId,
        runIndex,
        queue: 'standard' as const,
        request: {
          engine: 'chatgpt' as const,
          prompt_text: QUESTION,
          location_code: 2356,
          language_code: 'en',
          device: 'desktop' as const,
        },
        at: MONTH,
      })),
      MONTH,
    );
    return { workspaceId, projectId };
  }

  const waiting = async (tx: Tx, state: string): Promise<CollectTarget[]> => [
    ...(await tx<CollectTarget[]>`
      select id, provider, provider_task_id, engine, queue, run_index, attempt, cache_key, prompt_text,
             location_code, language_code, device, state, cost_micros::float8 as cost_micros
      from public.tasks where prompt_text = ${QUESTION} and state = ${state} order by run_index, attempt`),
  ];
  /** Posts what waits, at $0.0012 each. */
  const post = async (tx: Tx) => {
    const tasks = await waiting(tx, 'pending');
    await tx`update public.tasks set state = 'posting' where prompt_text = ${QUESTION} and state = 'pending'`;
    const costs = { statusCode: 20100, statusMessage: 'Task Created.', costMicros: 1200 };
    await markPosted(
      tx,
      tasks.map(({ id }) => ({ taskId: id, providerTaskId: randomUUID(), ...costs })),
      MONTH,
    );
  };
  const answer = (tx: Tx, task: CollectTarget) =>
    storeAnswer(tx, {
      task,
      parsed: {
        provider: 'dataforseo',
        engine: 'chatgpt',
        model_label: 'gpt-6',
        location_code: 2356,
        language_code: 'en',
        device: 'desktop',
        captured_at: MONTH.toISOString(),
        prompt_text: QUESTION,
        status: 'ok',
        status_code: 20000,
        status_message: 'Ok.',
        markdown: 'Corvana.',
        citations: [],
        fanout_queries: [],
        provider_brand_entities: [],
        local_businesses: [],
        searched_domains: [],
        check_url: null,
      },
      rawObjectKey: `raw/test/${task.id}.json`,
      rawBytes: 1,
      costMicros: task.cost_micros,
      now: MONTH,
    });

  it('splits every request between those who waited for it, answered or not, and adds their own calls', async () => {
    await inTest(async (tx) => {
      const one = await asking(tx, 'alice', 'trial');
      const two = await asking(tx, 'bob', 'trial');
      await billWorkspace(tx, one.workspaceId, { priceMinor: 599_900, foundingUntil: '2067-12-01' });
      await post(tx);
      const [first, second, third] = await waiting(tx, 'posted');
      // The first is answered. The second is asked again after a search error, and answered then. The third
      // never comes back. DataForSEO charged for all four.
      await answer(tx, first!);
      await retryAfterSearchError(tx, second!, { code: 40101, message: 'Search engine error.' }, MONTH);
      await post(tx);
      const again = (await waiting(tx, 'posted')).find((task) => task.attempt === 2);
      await answer(tx, again!);
      await failTasks(tx, [third!.id], { code: null, message: 'Never came back.' }, MONTH);
      await tx`
        insert into public.usage_events (workspace_id, project_id, kind, cost_micros, source, occurred_at)
        values (${one.workspaceId}, ${one.projectId}, 'llm_call', 500, ${randomUUID()}, ${MONTH}),
               (${one.workspaceId}, ${one.projectId}, 'page_fetch', 150, ${randomUUID()}, ${MONTH}),
               (${one.workspaceId}, ${one.projectId}, 'screenshot', 4000, ${randomUUID()}, ${MONTH}),
               -- Last month's is not this month's.
               (${one.workspaceId}, ${one.projectId}, 'llm_call', 900, ${randomUUID()},
                ${new Date(MONTH.getTime() - 1000)})`;

      const user = await founder(tx);
      const accounts = await asked(
        tx,
        user,
        (as) => as`
          select workspace_id, plan_name, founding, currency, price_minor::float8 as price, interval, since,
                 cost_micros::float8 as cost, saved_micros::float8 as saved
          from public.admin_account_costs(${MONTH})
          where workspace_id in (${one.workspaceId}, ${two.workspaceId})`,
      );
      expect(accounts).toEqual([
        {
          workspace_id: one.workspaceId,
          plan_name: 'Agency Starter',
          founding: true,
          currency: 'INR',
          price: 599_900,
          interval: 'month',
          since: MONTH,
          // Half of four requests, and 500, 150 and 4,000 of its own.
          cost: 4 * 600 + 4650,
          saved: 2 * 600,
        },
        {
          workspace_id: two.workspaceId,
          plan_name: '14-day trial',
          founding: false,
          currency: 'INR',
          price: null,
          interval: null,
          since: MONTH,
          cost: 4 * 600,
          saved: 2 * 600,
        },
      ]);

      // All of it is in the month's figures: four answers were given, two were asked for.
      const [all] = await asked(
        tx,
        user,
        (as) => as`
          select data_micros::int as data, llm_micros::int as llm, answers::int as answers, reused::int as reused,
                 saved_micros::int as saved
          from public.admin_business(${MONTH})`,
      );
      expect(all).toEqual({ data: 4 * 1200 + 4150, llm: 500, answers: 4, reused: 2, saved: 2400 });

      // A workspace younger than the time asked for is said to be.
      const long = new Date('2020-01-01T00:00:00Z');
      const [young] = await asked(
        tx,
        user,
        (as) => as`
          select a.since = w.created_at as young from public.admin_account_costs(${long}) a
          join (select id, created_at from public.admin_workspaces()) w on w.id = a.workspace_id
          where a.workspace_id = ${one.workspaceId}`,
      );
      expect(young).toEqual({ young: true });
    });
  });
});

describe('who pays, and who tries', () => {
  it('counts the plans that are paid for or a few days late, and the trials that run', async () => {
    await inTest(async (tx) => {
      const user = await founder(tx);
      const figures = async () => {
        const [row] = await asked(
          tx,
          user,
          (as) => as`
            select paying_agencies, paying_brands, annual_brands, trials, trials_ending, pilots, founding_taken
            from public.admin_business(${MONTH})`,
        );
        return row as Record<string, number>;
      };
      const before = await figures();
      const owner = await createUser(tx, 'owner', { confirmed: true });
      const today = dayOf(new Date());
      /** A workspace on a plan that charges nothing, for some days when it has an end. */
      const add = async (type: 'agency' | 'brand', plan: string, days: number | null = 14) => {
        const workspace = await createWorkspace(tx, owner, type, plan, plan);
        if (days !== null)
          await tx`
            update public.workspaces set plan_ends_at = ${startOfDay(addDays(today, days))}
            where id = ${workspace.id}`;
        return workspace;
      };

      await billWorkspace(tx, (await add('agency', 'trial')).id);
      await billWorkspace(tx, (await add('agency', 'trial')).id, { status: 'past_due' });
      await billWorkspace(tx, (await add('agency', 'trial')).id, { status: 'paused' });
      const brand = { plan: 'brand', priceMinor: 2_999_000, interval: 'year' as const };
      await billWorkspace(tx, (await add('brand', 'trial')).id, brand);
      await billWorkspace(tx, (await add('brand', 'trial')).id, { ...brand, interval: 'month' });
      await add('agency', 'trial');
      await add('agency', 'trial', 3);
      await add('agency', 'trial', -1);
      await add('agency', 'pilot', 30);
      // Nothing is charged for a deal of the founders'.
      await add('agency', 'scale', null);

      const after = await figures();
      const more = Object.fromEntries(Object.entries(after).map(([key, n]) => [key, n - before[key]!]));
      expect(more).toEqual({
        paying_agencies: 2,
        paying_brands: 2,
        annual_brands: 1,
        trials: 2,
        trials_ending: 1,
        pilots: 1,
        founding_taken: 0,
      });
      const [places] = await tx`
        select count(*)::int as taken from public.founding_places where taken_at is not null`;
      expect(after.founding_taken).toBe(places!.taken);
    });
  });
});

describe('what the days were paid for, and what the provider kept (section 4.9)', () => {
  const fee = (tx: Tx, id: string, minor: number, tax: number) => tx`
    update public.payments set fee_currency = 'INR', fee_minor = ${minor}, fee_tax_minor = ${tax} where id = ${id}`;
  const income = (tx: Tx, user: TestUser, from = MONTH, to = NOW) =>
    asked(
      tx,
      user,
      (as) => as`
        select currency, net_minor::float8 as net, fee_currency, fee_minor::float8 as fee,
               total_without_fee_minor::float8 as without_fee
        from public.admin_income(${from}, ${to})`,
    );

  it('counts a payment evenly over its days, without tax and what went back', async () => {
    await inTest(async (tx) => {
      const user = await founder(tx);
      const { id } = await customer(tx);
      // Agency Starter from 21 November to 20 December: ten of its thirty days have passed this month.
      const whole = await paid(tx, id);
      await fee(tx, whole, 41_628, 6_350);
      expect(await income(tx, user)).toEqual([
        { currency: 'INR', net: 333_300, fee_currency: 'INR', fee: 11_759, without_fee: 0 },
      ]);
      // In November the other ten, and all thirty by the end of the period.
      expect(await income(tx, user, startOfDay('2065-11-01'), MONTH)).toMatchObject([{ net: 333_300 }]);
      expect(await income(tx, user, startOfDay('2065-11-01'), startOfDay('2066-01-01'))).toMatchObject([
        { net: 999_900, fee: 35_278 },
      ]);

      // Half goes back. The provider keeps its fee.
      await tx`update public.payments set refunded_minor = ${1_179_882 / 2} where id = ${whole}`;
      expect(await income(tx, user)).toMatchObject([{ net: 166_650, fee: 11_759 }]);

      // Money that paid for nothing is no revenue; its fee is not known yet. Dollars stand apart.
      await paid(tx, id, { applied: false });
      const abroad = { sellerState: '09', country: 'GB', state: null };
      await paid(tx, id, { currency: 'USD', charge: taxOn(11_900, abroad) });
      expect(await income(tx, user)).toEqual([
        { currency: 'INR', net: 166_650, fee_currency: 'INR', fee: 11_759, without_fee: 0 },
        { currency: 'INR', net: 0, fee_currency: null, fee: 0, without_fee: 393_294 },
        { currency: 'USD', net: 3_967, fee_currency: null, fee: 0, without_fee: 3_967 },
      ]);
    });
  });

  it('adds the fees up by the month of the invoice, which begins at midnight in India', async () => {
    await inTest(async (tx) => {
      const user = await founder(tx);
      const { id } = await customer(tx);
      const minutesTo = (at: string) => (Date.parse(at) - later(-60).getTime()) / 60_000;
      const at = (when: string) => paid(tx, id, { minutes: minutesTo(when) });
      await fee(tx, await at('2065-11-30T18:29:00Z'), 41_628, 6_350);
      await fee(tx, await at('2065-11-30T18:31:00Z'), 41_628, 6_350);
      await fee(tx, await at('2065-12-05T06:00:00Z'), 41_628, 6_350);
      await at('2065-12-06T06:00:00Z');
      const fees = await asked(
        tx,
        user,
        (as) => as`
          select month, currency, payments, total_minor::float8 as total, fee_currency, fee_minor::float8 as fee,
                 fee_tax_minor::float8 as tax
          from public.admin_fees(${startOfDay('2065-11-01')})`,
      );
      const one = { currency: 'INR', fee_currency: 'INR' };
      expect(fees).toEqual([
        // The fee of a Starter charge as the requirements work it out: ₹352.78 and ₹63.50 of GST.
        { month: '2065-12', ...one, payments: 2, total: 2 * 1_179_882, fee: 2 * 35_278, tax: 2 * 6_350 },
        { month: '2065-12', ...one, fee_currency: null, payments: 1, total: 1_179_882, fee: null, tax: null },
        { month: '2065-11', ...one, payments: 1, total: 1_179_882, fee: 35_278, tax: 6_350 },
      ]);
    });
  });
});

describe('how DataForSEO answered (the prototype’s provider status codes)', () => {
  it('gives the last status of each request of a day, and of those that still wait', async () => {
    await inTest(async (tx) => {
      const user = await founder(tx);
      const hours = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
      const task = async (
        state: string,
        code: number | null,
        message: string,
        at: { posted?: Date; fetched?: Date; created?: Date },
      ) => {
        const key = randomUUID();
        await tx`
          insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                    language_code, device, state, status_code, status_message, posted_at,
                                    fetched_at, created_at)
          values (${key}, 'gemini', 'standard', 1, ${sha256Hex(key)}, 'x', 2356, 'en', 'desktop', ${state},
                  ${code}, ${message}, ${at.posted ?? null}, ${at.fetched ?? null}, ${at.created ?? hours(1)})`;
      };
      await task('collected', 20000, 'Ok.', { posted: hours(2), fetched: hours(1) });
      await task('collected', 40102, 'No Search Results.', { posted: hours(2), fetched: hours(1) });
      // Posted the day before yesterday, back today.
      await task('collected', 40102, 'No Search Results.', { posted: hours(40), fetched: hours(3) });
      await task('collected', 40102, 'No Search Results.', { posted: hours(40), fetched: hours(30) });
      await task('failed', null, 'Never came back.', { posted: hours(49), fetched: hours(1) });
      await task('failed', 40501, 'Invalid Field.', { created: hours(5) });
      // Put back until the next hour, and the balance ran out three days ago.
      await task('pending', 40205, 'Hourly duplicate-task limit.', { created: hours(1) });
      await task('pending', 40210, 'Insufficient Funds.', { created: hours(72) });

      const codes = await asked(
        tx,
        user,
        (as) => as`select * from public.admin_status_codes(${hours(24)}) order by status_code nulls first`,
      );
      expect(codes).toEqual([
        { status_code: null, message: 'Never came back.', requests: 1 },
        { status_code: 20000, message: 'Ok.', requests: 1 },
        { status_code: 40102, message: 'No Search Results.', requests: 2 },
        { status_code: 40205, message: 'Hourly duplicate-task limit.', requests: 1 },
        { status_code: 40210, message: 'Insufficient Funds.', requests: 1 },
        { status_code: 40501, message: 'Invalid Field.', requests: 1 },
      ]);
    });
  });
});

describe('the founders alone', () => {
  it.each([
    'admin_business(now())',
    'admin_income(now(), now())',
    'admin_fees(now())',
    'admin_account_costs(now())',
    'admin_status_codes(now())',
  ])('%s', async (call) => {
    await inTest(async (tx) => {
      const owner = await createUser(tx, 'owner');
      await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'trial');
      expect(
        await refusal(asUser(tx, owner, (as) => as.unsafe(`select * from public.${call}`))),
      ).toMatchObject({ hint: 'not_founder' });
    });
  });
});
