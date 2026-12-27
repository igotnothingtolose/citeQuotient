import { addDays, dayOf, daysBetween, periodFrom, type Day, type Period } from '@cq/billing';
import { NORTHLIGHT, type PersonKey, type WorkspaceSpec } from './data';
import { freshWorkspace, type Tx } from './spec-store';

/*
 * Step 15's part of `pnpm seed:spec` (sections 5 and 8): the usage meter's sample in a workspace of its own,
 * replaced on every run, and a plan that is paid for, which its Owner can cancel. Only the plan is written. A
 * payment, its invoice and a saved method come from the payment provider alone, so none is made up. Local
 * only.
 */

/** Section 5's meter: what Agency Starter has used on day 18 of 30. */
export const METER = { day: 18, prompts: 86, audits: 7, answers: 4_380 } as const;
/** The answers are told in batches: one a day for each client, over as many days. */
const ANSWER_DAYS = 15;
/** What one costs us, as the requirements size a month of tracking: $0.0017. */
const ANSWER_MICROS = 1_700;

const questions = NORTHLIGHT.projects.reduce((sum, { prompts }) => sum + prompts.length, 0);

/** Northlight's four clients once more, without the last of Halvora's questions. */
export const METER_WORKSPACE: WorkspaceSpec = {
  ...NORTHLIGHT,
  name: 'Northlight Digital (day 18)',
  pendingInvites: [],
  projects: NORTHLIGHT.projects.map((project) =>
    project.brandName === 'Halvora Skincare'
      ? { ...project, prompts: project.prompts.slice(0, METER.prompts - questions) }
      : project,
  ),
  corvanaAudit: false,
};

/** The month that is on its 18th day today, as long as the calendar has it: the sample's is 30 days long. */
export const monthOnDay18 = (today: Day): Period => periodFrom(addDays(today, 1 - METER.day), 'month');

/**
 * Has a seeded workspace pay for its plan by the month in rupees, as after a first payment on the first day of
 * this month of it. No saved method is behind it, so nothing is ever looked up at the provider, and its
 * renewal is asked for by a payment page. The Owner has to be acting.
 */
export async function payByTheMonth(tx: Tx, workspaceId: string, { start, end }: Period): Promise<void> {
  await tx`
    select public.save_billing_details(${workspaceId}, 'Northlight Digital LLP',
      ${'4 Example Lane\nPune 411045, Maharashtra'}, '27', '27AAKFN4821M1ZV')`;
  await tx`
    update public.subscriptions s
    set currency = 'INR', interval = 'month', price_minor = p.price_inr_minor, started_at = ${start},
        period_start = ${start}, period_end = ${end}, anchor_day = ${Number(dayOf(start).slice(8))},
        paid_until = ${end}, collection = 'auto', provider = 'razorpay', method_label = 'UPI'
    from public.plans p
    where p.id = s.plan_id and s.workspace_id = ${workspaceId}`;
}

export interface MeterDemoSummary {
  readonly workspace: string;
  readonly workspaceId: string;
  /** How long the period is that it is on day 18 of. */
  readonly days: number;
}

export async function writeMeterDemo(
  tx: Tx,
  people: Readonly<Record<PersonKey, string>>,
  now: Date,
): Promise<MeterDemoSummary> {
  const workspaceId = await freshWorkspace(tx, people, METER_WORKSPACE);
  const month = monthOnDay18(dayOf(now));
  await payByTheMonth(tx, workspaceId, month);
  // What it has used, as the worker records it: an audit every other day, and each client's answers.
  await tx`
    insert into public.usage_events (workspace_id, kind, source, occurred_at)
    select ${workspaceId}, 'audit', 'spec.audit:' || ${workspaceId} || ':' || n,
           ${month.start}::timestamptz + (2 * n - 1) * interval '1 day' + interval '10 hours'
    from generate_series(1, ${METER.audits}::int) as n`;
  const batch = METER.answers / ANSWER_DAYS / METER_WORKSPACE.projects.length;
  await tx`
    insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, source,
                                     occurred_at)
    select p.workspace_id, p.id, 'answer', ${batch}, ${batch * ANSWER_MICROS}, 'USD',
           'spec.answers:' || p.id || ':' || day,
           ${month.start}::timestamptz + day * interval '1 day' + interval '12 hours'
    from public.projects p cross join generate_series(1, ${ANSWER_DAYS}::int) as day
    where p.workspace_id = ${workspaceId}`;
  return {
    workspace: METER_WORKSPACE.name,
    workspaceId,
    days: daysBetween(dayOf(month.start), dayOf(month.end)),
  };
}
