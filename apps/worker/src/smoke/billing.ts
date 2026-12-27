import { plural } from '@cq/audit';
import { addDays, dayOf, daysBetween, formatMoney, longDay, type Currency } from '@cq/billing';
import type { Db } from '@cq/db/pipeline';
import { readScenario, releaseEmails, type ScenarioState } from './billing-state';
import {
  CUSTOMERS,
  found,
  GROWTH,
  heard,
  note,
  saveDetails,
  STARTER,
  STEPS,
  sumWords,
  type Finding,
  type Scenario,
  type ScenarioRun,
  type Step,
} from './billing-steps';
import { movePlan, type MovedDates, type PlanDay } from './plan-days';
import { asFounder, watchUntil, type WatchOptions } from './smoke';

/*
 * `pnpm billing:scenario` (step 15, testing instructions 2 to 4): a founder is the customer of a workspace of
 * their own, on staging with Razorpay's Test Mode, and goes through a plan's life in an hour. The command
 * says what to press at each step (`./billing-steps`), moves the plan's dates so that the day for it has come
 * (`./plan-days`), waits for the worker, and sets what was charged beside what the requirements say. It asks
 * nothing of Razorpay itself and needs no key of theirs.
 */

// Setting it up ---------------------------------------------------------------------------------------

/** What has to be in place before anybody can pay. The words say where a founder sets it. */
async function readTerms(db: Db, scenario: Scenario): Promise<Pick<ScenarioRun, 'sellerState' | 'prices'>> {
  const { country, currency } = CUSTOMERS[scenario];
  const [terms] = await db<{ open: boolean; currency: Currency; seller_state: string | null }[]>`
    select private.payments_open(${country}) as open, private.currency_for(${country}) as currency,
           (select d.state from public.seller_details d) as seller_state`;
  if (terms?.currency !== currency)
    throw new Error(
      `There are no prices in ${currency} yet: a customer in that country pays in ${terms?.currency}.`,
    );
  if (!terms.open || terms.seller_state === null)
    throw new Error(
      'Nobody can pay yet. On /admin, card “Taking payment”, enter our details and, for customers abroad, this ' +
        'financial year’s Letter of Undertaking, and open payment (docs/runbooks/deployment.md, “Payments”).',
    );
  const prices = await db<{ plan_id: string; founding: number | null; list: number }[]>`
    select p.id as plan_id, private.plan_price(p.id, ${currency}, 'month', true)::float8 as founding,
           private.plan_price(p.id, ${currency}, 'month', false)::float8 as list
    from public.plans p where p.id in (${STARTER}, ${GROWTH})`;
  return {
    sellerState: terms.seller_state,
    prices: Object.fromEntries(prices.map(({ plan_id, founding, list }) => [plan_id, { founding, list }])),
  };
}

const isOver = (scenario: Scenario, state: ScenarioState): boolean =>
  STEPS[scenario].every((step) => step.applies?.(state) === false || step.done(state));

/** The founder's last workspace for a scenario, and whether that run is over. */
async function lastRun(
  db: Db,
  ownerId: string,
  scenario: Scenario,
  now: Date,
): Promise<{ readonly workspaceId: string; readonly over: boolean } | null> {
  const [last] = await db<{ id: string }[]>`
    select w.id from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner' and m.user_id = ${ownerId}
    where w.name = ${CUSTOMERS[scenario].workspace} and w.status = 'active'
    order by w.created_at desc limit 1`;
  return last ? { workspaceId: last.id, over: isOver(scenario, await readScenario(db, last.id, now)) } : null;
}

/** Whether there is a run that was stopped halfway. */
export async function isUnderWay(db: Db, ownerId: string, scenario: Scenario, now: Date): Promise<boolean> {
  return (await lastRun(db, ownerId, scenario, now))?.over === false;
}

/**
 * The founder's workspace for a scenario: the one of a run that was stopped halfway, else a new one on its
 * trial. With `anew` that run is given up as an Owner would do it: its workspace is deleted after 30 days.
 */
export async function prepareScenario(
  db: Db,
  ownerId: string,
  scenario: Scenario,
  { anew, now }: { readonly anew: boolean; readonly now: Date },
): Promise<ScenarioRun> {
  return asFounder(db, ownerId, async (tx) => {
    const terms = await readTerms(tx, scenario);
    const last = await lastRun(tx, ownerId, scenario, now);
    if (last && !last.over && !anew) return { scenario, workspaceId: last.workspaceId, ownerId, ...terms };
    if (last && !last.over) await tx`select public.request_workspace_deletion(${last.workspaceId})`;

    const { workspace: name, country } = CUSTOMERS[scenario];
    const [made] = await tx<{ id: string }[]>`
      select id from public.create_workspace('agency', ${name}, ${country})`;
    const run = { scenario, workspaceId: made!.id, ownerId, ...terms };
    // Not by `choose_plan`: a person has one trial, and this must not use up the founder's own.
    await tx`
      update public.workspaces
      set plan_id = 'trial', plan_started_at = now(), plan_ends_at = now() + interval '14 days'
      where id = ${run.workspaceId}`;
    await saveDetails(tx, run, 'elsewhere');
    return run;
  });
}

// The run ---------------------------------------------------------------------------------------------

/** "it renews in 7 days", as the moved dates have it. */
function movedWords({ is, n }: PlanDay, { end }: MovedDates, ending: boolean, now: Date): string {
  const left = daysBetween(dayOf(now), end);
  const over = ending ? 'ends' : 'renews';
  switch (is) {
    case 'day':
      return `today is day ${n} of its period`;
    case 'renewal':
      return left === 0 ? `it ${over} today` : `it ${over} in ${plural(left, 'day')}`;
    case 'overdue':
      return `its renewal failed ${plural(n, 'day')} ago`;
    case 'closing':
      return n === 0 ? 'its data is to be deleted today' : `its data is to be deleted in ${plural(n, 'day')}`;
  }
}

function planWords({ workspace, plan }: ScenarioState): string {
  if (!workspace) return 'The workspace is deleted.';
  if (!plan) return 'On its trial.';
  const { name, status, start, end, paid_until: paidUntil, ending, closes } = plan;
  const kept = closes ? `, its data kept until ${longDay(closes)}` : '';
  if (status === 'paused') return `${name} is paused${kept}.`;
  if (status === 'cancelled') return `${name} has ended${kept}.`;
  return paidUntil <= start
    ? `${name}, the renewal of ${longDay(start)} not paid yet.`
    : `${name}, ${ending ? 'ends' : 'renews'} on ${longDay(end)}, paid until ${longDay(addDays(paidUntil, -1))}.`;
}

/** One line of progress, written whenever it changes. */
export function scenarioProgress(state: ScenarioState): string {
  const { page, bills, emails, email_failure: failure, mandates } = state;
  const parts = [planWords(state)];
  if (page?.state === 'requested') parts.push('Razorpay’s page is being opened.');
  if (page?.state === 'open')
    parts.push(
      `Razorpay’s page is open${page.total === null ? '' : `, ${formatMoney(page.total, page.currency)} to pay`}.`,
    );
  if (page?.state === 'failed')
    parts.push(`The last page did not work: ${page.problem ?? 'no reason was kept'}.`);
  const unprinted = bills.filter((bill) => !bill.printed).length;
  if (unprinted > 0) parts.push(`${plural(unprinted, 'invoice')} being made.`);
  if (mandates.ending > 0) parts.push('The old mandate is being stopped.');
  const sent = Object.values(emails).reduce((sum, count) => sum + count, 0);
  if (sent > 0) parts.push(`${plural(sent, 'email')} sent.`);
  if (failure !== null) parts.push(`An email did not go: ${failure}`);
  return parts.join(' ');
}

/** What a founder keeps of a run: its invoices, and what cannot be seen on a screen. */
export async function scenarioReport(db: Db, run: ScenarioRun, state: ScenarioState): Promise<Finding[]> {
  const [year] = await db<{ name: string; first: number; last: number; count: number }[]>`
    select i.financial_year as name, min(i.sequence)::int as "first", max(i.sequence)::int as "last",
           count(*)::int as count
    from public.invoices i
    where i.financial_year in (
      select o.financial_year from public.invoices o join public.payments p on p.id = o.payment_id
      where p.workspace_id = ${run.workspaceId})
    group by 1 order by 1 desc limit 1`;
  return [
    ...state.bills.map((bill) =>
      note(`${bill.invoice ?? 'No invoice'}: ${bill.description}. ${sumWords(bill, bill.currency)}.`),
    ),
    ...(year
      ? [
          found(
            year.last - year.first + 1 === year.count,
            `${year.name} has ${plural(year.count, 'invoice')}, number ${year.first} to ${year.last}, none left out.`,
          ),
        ]
      : []),
    // A deleted workspace has no pages left to tell its messages by; that run looks at them on the way.
    ...(state.workspace ? [heard(state)] : []),
    note(
      'Look at /admin, card “Taking payment”, after 3 in the morning in India: the nightly comparison with Razorpay must have found nothing.',
    ),
  ];
}

const MARKS = { ok: '✓', wrong: '✗', note: '•' } as const;

export interface ScenarioOptions {
  readonly watch: WatchOptions;
  /** Waits until the founder has seen enough of a step. */
  readonly goOn: () => Promise<void>;
}

/** Goes through the steps that are left. True when every one was done and nothing was wrong. */
export async function runScenario(
  db: Db,
  run: ScenarioRun,
  { watch, goOn }: ScenarioOptions,
): Promise<boolean> {
  const { log: say, now } = watch;
  const { workspaceId, ownerId, scenario } = run;
  let allRight = true;
  const show = (findings: readonly Finding[]) => {
    for (const { is, text } of findings) say(`   ${MARKS[is]} ${text}`);
    if (findings.some(({ is }) => is === 'wrong')) allRight = false;
  };
  const read = async () => {
    await releaseEmails(db, workspaceId, now());
    return readScenario(db, workspaceId, now());
  };
  const until = (done: (state: ScenarioState) => boolean) =>
    watchUntil({ read, line: scenarioProgress, done }, { ...watch, log: (line) => say(`   ${line}`) });
  let state = await read();

  /** Goes through one step; false when the wait was over before it was done. */
  const take = async (step: Step): Promise<boolean> => {
    const { first, day, ready = () => true, todo, done } = step;
    if (first) await asFounder(db, ownerId, (tx) => first(tx, run));
    // On the day of a renewal the worker begins the next period, whose dates must not be moved as well.
    const begun = day?.is === 'renewal' && day.n === 0 && step.ready?.(state) === true;
    const moved = day && !begun ? await movePlan(db, workspaceId, day, now()) : null;
    if (day && moved)
      say(
        `   The plan’s dates went back ${plural(moved.by, 'day')}: ${movedWords(day, moved, state.plan?.ending ?? false, now())}.`,
      );
    state = await until((then) => ready(then) || done(then));
    if (done(state)) return true;
    if (!ready(state)) return false;
    for (const line of todo?.(state, run, now()) ?? []) say(`   → ${line}`);
    state = await until(done);
    return done(state);
  };

  const steps = STEPS[scenario].filter((step) => step.applies?.(state) !== false);
  const before = steps.findIndex((step) => !step.done(state));
  if (before > 0) say(`Steps 1 to ${before} are done.`);
  for (const [index, step] of steps.entries()) {
    // Whether there is a founding price that can end is known once the first payment is in.
    if (index < before || step.applies?.(state) === false) continue;
    if (index > before) await goOn();
    say(`\n${index + 1} of ${steps.length}. ${step.title}`);
    if (!(await take(step))) {
      say(
        '\nThe wait is over, and this step is not done. Does the worker run, with the keys of Razorpay’s Test Mode ' +
          'and of the mail service? The same command goes on from here; with --new it starts in a new workspace.',
      );
      return false;
    }
    show(step.findings(state, run));
  }

  say('\nThe invoices of this run, for the accountant. Their periods overlap because the dates were moved:');
  show(await scenarioReport(db, run, state));
  say(allRight ? '\nEverything is as it should be.' : '\nNot everything is as it should be: see ✗ above.');
  return allRight;
}
