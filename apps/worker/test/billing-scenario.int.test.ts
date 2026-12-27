import { afterQuietHours, DEFAULT_QUIET_FROM } from '@cq/core';
import { asUser, DATABASE_URL, fillSeller, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { isUnderWay, prepareScenario, runScenario } from '../src/smoke/billing';
import { releaseEmails } from '../src/smoke/billing-state';
import { SCENARIO_WORDS, STEPS, type Scenario, type ScenarioRun } from '../src/smoke/billing-steps';
import { MINUTE_MS, start } from './billing-support';

/*
 * `pnpm billing:scenario` against the database, with the worker's own jobs and a payment provider in memory:
 * what the founders' run on staging does (step 15, testing instructions 2 to 4). The test is the founder, who
 * does what the command says, and their bank. That each charge is right is what the command itself looks at.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

/** Now, or nine in the morning in India while it is night there: no run of a few minutes crosses midnight. */
const NOW = afterQuietHours(new Date(), DEFAULT_QUIET_FROM, 'Asia/Kolkata');

/** A founder at their desk, and the worker that serves them. */
async function atTheDesk(tx: Tx) {
  const worker = await start(tx, { clock: NOW });
  // The database's clock can be in the financial year before.
  await fillSeller(tx);
  const { owner: founder, provider, deps } = worker;
  const { now } = deps;
  /** Whether Razorpay's messages reach us. */
  const webhook = { works: true };
  const said: string[] = [];

  const prepare = (scenario: Scenario, anew = false) =>
    prepareScenario(tx, founder.id, scenario, { anew, now: now() });

  /**
   * The founder does what the last lines say, and the worker its work, until the run is over. With `most` the
   * founder leaves after so many things, and the command waits for nobody.
   */
  const go = async (run: ScenarioRun, most = Infinity): Promise<boolean> => {
    const id = run.workspaceId;
    const hear = async (at: string) => {
      const about = at.startsWith('sub_') ? { mandateId: at } : { linkId: at };
      if (webhook.works) await worker.hear({ id: `evt_${at}_${said.length}`, ...about });
    };
    const pay = async (method?: string) => {
      const [page] = await tx<{ at: string }[]>`
        select coalesce(mandate_id, link_id) as at from public.checkouts
        where workspace_id = ${id} and state = 'open'`;
      provider.pay(page!.at, now(), method);
      await hear(page!.at);
    };
    const buy = async (kind: string, plan: string) => {
      await asUser(tx, founder, (as) => as`select public.request_checkout(${id}, ${kind}, ${plan}, 'month')`);
      await worker.look();
      await pay();
    };
    /** In Razorpay's Dashboard. */
    const charge = async (goesThrough: boolean) => {
      const [plan] = await tx<{ mandate: string }[]>`
        select provider_subscription_id as mandate from public.subscriptions where workspace_id = ${id}`;
      if (goesThrough) provider.renew(plan!.mandate, now());
      else provider.fail(plan!.mandate);
      await hear(plan!.mandate);
    };
    const doings: readonly (readonly [when: RegExp, () => Promise<unknown>])[] = [
      [/“Continue to payment”/, () => buy('subscribe', 'starter')],
      [/“Charge as Success”/, () => charge(true)],
      [/“Charge as Failure”/, () => charge(false)],
      [/“Switch to Agency Growth”/, () => buy('upgrade', 'growth')],
      [
        /“Switch to Agency Starter”/,
        () =>
          asUser(tx, founder, (as) => as`select public.change_plan_at_renewal(${id}, 'starter', 'month')`),
      ],
      [/success@razorpay/, () => pay('UPI')],
      [/Open the link in the reminder|this renewal is paid on a page/, () => pay()],
      [
        /“Cancel plan”/,
        () =>
          asUser(tx, founder, async (as) => {
            await as`select public.request_data_export(${id})`;
            await as`select public.cancel_subscription(${id}, null)`;
          }),
      ],
    ];

    let todo: string[] = [];
    let did = 0;
    return runScenario(tx, run, {
      goOn: () => Promise.resolve(),
      watch: {
        timeoutMs: 10 * MINUTE_MS,
        everyMs: 5_000,
        now,
        log: (line) => {
          said.push(line);
          if (line.startsWith('   →')) todo.push(line);
        },
        sleep: async () => {
          worker.at(new Date(now().getTime() + MINUTE_MS));
          if (did < most && todo.length > 0) {
            did += 1;
            const words = todo.join('\n');
            todo = [];
            const doing = doings.find(([when]) => when.test(words));
            if (!doing) throw new Error(`nobody knows how to do this:\n${words}`);
            await doing[1]();
          }
          await worker.work();
          await worker.papers();
          await worker.notices();
          await worker.exports();
          await worker.closing();
        },
      },
    });
  };

  return {
    founder,
    worker,
    now,
    webhook,
    said,
    prepare,
    go,
    underWay: (scenario: Scenario) => isUnderWay(tx, founder.id, scenario, now()),
    subjects: () => worker.emails.map(({ subject }) => subject),
    totals: async ({ workspaceId }: ScenarioRun) =>
      [
        ...(await tx`
        select kind, total_minor::float8 as total from public.payments
        where workspace_id = ${workspaceId} and applied order by paid_at, created_at`),
      ].map((row) => [row.kind as string, row.total as number]),
  };
}
/** Nothing that the command looked at was wrong. */
const wrong = (said: readonly string[]) => said.filter((line) => line.startsWith('   ✗'));
const titles = (said: readonly string[]) =>
  said.flatMap((line) => /^\n\d+ of \d+\. (.+)$/.exec(line)?.slice(1) ?? []);

describe('a run of `pnpm billing:scenario`', () => {
  it('goes through the whole life of a plan in rupees (F8-09 to F8-14)', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      const { said, worker } = desk;
      expect(await desk.underWay('inr')).toBe(false);
      const run = await desk.prepare('inr');
      expect(await desk.go(run)).toBe(true);
      expect(wrong(said)).toEqual([]);
      expect(titles(said)).toEqual(STEPS.inr.map((step) => step.title));
      expect(await desk.totals(run)).toEqual([
        ['subscribe', 707_882],
        ['renewal', 707_882],
        ['upgrade', expect.any(Number)],
        ['renewal', 1_769_882],
        ['renewal', 707_882],
      ]);
      expect(desk.subjects()).toEqual([
        expect.stringMatching(/^Your renewal on .+: ₹17,698\.82 to pay$/),
        expect.stringMatching(/^Reminder: your renewal on .+ is not paid yet$/),
        expect.stringMatching(/^Your renewal on .+: ₹7,078\.82 to pay$/),
        'Your Agency Starter plan has ended',
      ]);
      expect(said).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^ {3}✓ ₹5,999\.00 \+ IGST ₹1,079\.82 = ₹7,078\.82\. Visa card ending 4366, invoice INV\//,
          ),
          expect.stringMatching(/^ {3}✓ Founding place \d+ of 25, with the price kept until /),
          expect.stringMatching(
            /^ {3}→ It is day 10 of \d+, so it asks for \d+ days at the difference in price: /,
          ),
          expect.stringMatching(/^ {3}✓ ₹14,999\.00 \+ CGST ₹1,349\.91 \+ SGST ₹1,349\.91 = ₹17,698\.82\. /),
          '   ✓ UPI AutoPay pays the renewals from now on.',
          expect.stringMatching(/^ {3}✓ 5 messages of Razorpay’s came, and all were acted on\.$/),
          '\nEverything is as it should be.',
        ]),
      );
      expect(worker.told).toEqual([]);
      // It is over, so the next run is a new one.
      expect(await desk.underWay('inr')).toBe(false);
    });
  });

  it('and in dollars, to the end of the founding price (F8-10, F8-11)', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      const run = await desk.prepare('usd');
      expect(await desk.go(run)).toBe(true);
      expect(wrong(desk.said)).toEqual([]);
      expect(titles(desk.said)).toEqual(STEPS.usd.map((step) => step.title));
      expect(await desk.totals(run)).toEqual([
        ['subscribe', 7_140],
        ['renewal', 7_140],
        ['renewal', 11_900],
        ['upgrade', expect.any(Number)],
      ]);
      expect(desk.subjects()).toEqual([
        expect.stringMatching(/^Your founding price ends on /),
        expect.stringMatching(/^Your renewal on .+: \$119\.00 to pay$/),
        'Your Agency Growth plan has ended',
      ]);
    });
  });

  it('leaves out the end of the founding price when all of its places are taken', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      await tx`update public.founding_places
               set taken_at = now(), locked_until = current_date + 700, held_until = null where taken_at is null`;
      const run = await desk.prepare('usd');
      expect(await desk.go(run)).toBe(true);
      expect(titles(desk.said)).toEqual([0, 1, 4, 5, 6].map((step) => STEPS.usd[step]!.title));
      expect(desk.said).toContain('   • The founding places are all taken, so it pays the list price.');
      expect((await desk.totals(run)).slice(0, 2)).toEqual([
        ['subscribe', 11_900],
        ['renewal', 11_900],
      ]);
    });
  });

  it('follows a renewal that is not paid to the deletion of the workspace (F8-14, SP-33)', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      const run = await desk.prepare('late');
      expect(await desk.go(run)).toBe(true);
      expect(wrong(desk.said)).toEqual([]);
      expect(titles(desk.said)).toEqual(STEPS.late.map((step) => step.title));
      expect(desk.subjects()).toEqual([
        expect.stringMatching(/^Your renewal of .+ was not paid$/),
        expect.stringMatching(/^Your renewal of .+ is still not paid$/),
        expect.stringMatching(/^Tracking pauses on .+: your renewal is not paid$/),
        'Tracking is paused: your renewal was not paid',
        expect.stringMatching(/^On .+ your data is deleted$/),
      ]);
      expect(await tx`select 1 from public.workspaces where id = ${run.workspaceId}`).toHaveLength(0);
      expect(await desk.totals(run)).toEqual([['subscribe', 707_882]]);
    });
  });

  it('goes on where it stopped, however often, and moves no date twice', async () => {
    const moves = (said: readonly string[]) => said.filter((line) => line.includes('dates went back'));
    const whole: { moves?: string[]; totals?: unknown } = {};
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      const run = await desk.prepare('inr');
      expect(await desk.go(run)).toBe(true);
      whole.moves = moves(desk.said);
      whole.totals = await desk.totals(run);
    });
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      const { said } = desk;
      const run = await desk.prepare('inr');
      expect(await desk.go(run, 0)).toBe(false);
      expect(said.at(-1)).toMatch(/^\nThe wait is over, and this step is not done\./);
      expect(moves(said)).toEqual([]);

      let rounds = 1;
      while (await desk.underWay('inr')) {
        // Every time the same workspace, and the founder leaves after one thing.
        expect(await desk.prepare('inr')).toEqual(run);
        const over = await desk.go(run, 1);
        rounds += 1;
        expect(over).toBe(!(await desk.underWay('inr')));
      }
      expect(rounds).toBe(1 + STEPS.inr.filter((step) => step.todo).length);
      expect(said).toContain('Steps 1 to 5 are done.');
      expect(wrong(said)).toEqual([]);
      expect(moves(said)).toEqual(whole.moves);
      expect(await desk.totals(run)).toEqual(whole.totals);
    });
  });

  it('is given up for a new one with --new, as an Owner would do it', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      const first = await desk.prepare('usd');
      const second = await desk.prepare('usd', true);
      expect(second.workspaceId).not.toBe(first.workspaceId);
      expect(await tx`select status from public.workspaces where id = ${first.workspaceId}`).toEqual([
        { status: 'deletion_scheduled' },
      ]);
      // Another scenario has a workspace of its own, and leaves this one alone.
      await desk.prepare('late', true);
      expect(await desk.prepare('usd')).toEqual(second);
    });
  });
});

describe('what a run finds wrong', () => {
  it('is a charge that is not what the plan costs, and messages that never come', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      desk.webhook.works = false;
      const run = await desk.prepare('late');
      const dearer = { ...run, prices: { ...run.prices, starter: { founding: 700_000, list: 999_900 } } };
      expect(await desk.go(dearer)).toBe(false);
      expect(wrong(desk.said)).toEqual([
        expect.stringMatching(/= ₹7,078\.82\. .+ It should be ₹7,000\.00 \+ IGST ₹1,260\.00 = ₹8,260\.00\.$/),
        expect.stringMatching(/None of Razorpay’s messages reached us/),
      ]);
      expect(desk.said.at(-1)).toBe('\nNot everything is as it should be: see ✗ above.');
    });
  });
});

describe('before a run', () => {
  it('payment has to be open, and a currency has to have prices', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      await expect(desk.prepare('gbp')).rejects.toThrow(
        'There are no prices in GBP yet: a customer in that country pays in USD.',
      );
      await tx`update public.plans set price_gbp_minor = 9900 where id = 'starter'`;
      await tx`update public.plans set price_gbp_minor = 24900 where id = 'growth'`;
      const { workspaceId, prices } = await desk.prepare('gbp');
      expect(prices).toEqual({
        starter: { founding: null, list: 9_900 },
        growth: { founding: null, list: 24_900 },
      });
      expect(
        await tx`select w.billing_country, w.plan_id, d.legal_name, d.state
                 from public.workspaces w join public.billing_details d on d.workspace_id = w.id
                 where w.id = ${workspaceId}`,
      ).toEqual([
        { billing_country: 'GB', plan_id: 'trial', legal_name: 'Kettle & Key Agency Ltd', state: null },
      ]);

      await tx`delete from public.ops_flags where key = 'payments_open'`;
      await expect(desk.prepare('inr')).rejects.toThrow(
        /^Nobody can pay yet\. On \/admin, card “Taking payment”/,
      );
      expect(await desk.underWay('inr')).toBe(false);
    });
  });

  it('every scenario says what it is', () => {
    expect(Object.keys(SCENARIO_WORDS)).toEqual(Object.keys(STEPS));
  });
});

describe('an email that waits for the morning', () => {
  it('goes at once while a founder waits for it, and the others still wait', async () => {
    await inTest(async (tx) => {
      const desk = await atTheDesk(tx);
      const [mine, other] = [await desk.prepare('usd'), await desk.prepare('late')];
      const morning = new Date(NOW.getTime() + 8 * 60 * MINUTE_MS);
      for (const { workspaceId } of [mine, other])
        await tx`insert into public.billing_notices (workspace_id, kind, about, due_at)
                 values (${workspaceId}, 'reminder', '2027-01-20', ${morning})`;
      await releaseEmails(tx, mine.workspaceId, NOW);
      const due = async ({ workspaceId }: ScenarioRun) =>
        (await tx`select due_at from public.billing_notices where workspace_id = ${workspaceId}`)[0]
          ?.due_at as Date;
      expect(await due(mine)).toEqual(NOW);
      expect(await due(other)).toEqual(morning);
    });
  });
});
