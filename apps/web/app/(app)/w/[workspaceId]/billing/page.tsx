import { daysLeft } from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { formatDate } from '../../../../../lib/format';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { countryName } from '../../../../../lib/workspaces/countries';
import {
  currencyFor,
  fetchPlans,
  getPlanUsage,
  planPrice,
  signupPlans,
  usageLine,
  type PlanUsage,
} from '../../../../../lib/workspaces/plans';
import { canManageBilling } from '../../../../../lib/workspaces/roles';
import { NoAccess, PageHead } from '../../../shell/parts';

export const metadata: Metadata = { title: 'Usage and billing' };

/**
 * Usage and billing: the Owner's page (SP-04). Step 07 shows the plan and what counts against its
 * limits; payments, the usage meter with its warnings, plan changes and invoices come with billing
 * (step 15). A trial or pilot shows the plans to move to, as the prototype's trial billing page does.
 */
export default async function BillingPage(props: PageProps<'/w/[workspaceId]/billing'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/billing`);
  if (!canManageBilling(workspace.role)) {
    return (
      <NoAccess title="Usage and billing">
        Only the workspace’s Owner sees billing, plan changes and invoices.
      </NoAccess>
    );
  }
  const [usage, plans] = await Promise.all([getPlanUsage(workspace.id), fetchPlans(await createClient())]);
  const agency = workspace.type === 'agency';
  const currency = currencyFor(workspace.billingCountry, plans);
  const current = plans.find((plan) => plan.id === usage.planId);
  const timed = usage.kind === 'trial' || usage.kind === 'pilot';
  const now = new Date();

  const limits = (
    <dl className="kv">
      <dt>Projects</dt>
      <dd>{usageLine('projects', usage, agency)}</dd>
      <dt>Prompts</dt>
      <dd>{usageLine('prompts', usage, agency)}</dd>
      {usage.limits.daily_prompts === 0 ? null : (
        <>
          <dt>Daily prompts</dt>
          <dd>{usageLine('daily_prompts', usage, agency)}</dd>
        </>
      )}
      {usage.limits.audits === 0 ? null : (
        <>
          <dt>{timed ? 'Audits' : 'Audits this month'}</dt>
          <dd>{usageLine('audits', usage, agency)}</dd>
        </>
      )}
    </dl>
  );

  const details = (
    <section className="card">
      <div className="card-h">
        <div className="t">
          <h3>Billing details</h3>
          <p>The billing country decides the currency and the tax on invoices.</p>
        </div>
      </div>
      <dl className="kv">
        <dt>Workspace</dt>
        <dd>{workspace.name}</dd>
        <dt>Billing country</dt>
        <dd>{countryName(workspace.billingCountry)}</dd>
        <dt>Currency</dt>
        <dd>{currency}</dd>
        <dt>Invoices</dt>
        <dd>None yet</dd>
      </dl>
    </section>
  );

  if (!usage.planId) {
    return (
      <div className="wrap">
        <PageHead title="Usage and billing" sub="Your plan, usage this period and invoices." />
        <div className="grid g2">
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>Plan</h3>
              </div>
            </div>
            <p>
              <b>No plan yet.</b> Nothing is charged. Start the 14-day trial to add a project.
            </p>
            <div className="row mt16">
              <Link href={`/workspaces/${workspace.id}/plan`} className="btn pri">
                Choose a plan
              </Link>
            </div>
          </section>
          {details}
        </div>
      </div>
    );
  }

  if (timed) {
    const name = usage.kind === 'trial' ? 'trial' : 'pilot';
    const sub =
      usage.ended || !usage.endsAt
        ? `Your ${name} has ended. Tracking is paused; your projects and prompts are kept for when you choose a plan.`
        : `${dayCount(daysLeft(usage.endsAt, now))} left in your ${name}. Your projects and prompts stay when you choose a plan.`;
    return (
      <div className="wrap">
        <PageHead title="Choose a plan" sub={sub} />
        <PlansToMoveTo plans={signupPlans(plans, workspace.type)} currency={currency} />
        <div className="callout mt16 small">
          <b>Payment is not open yet.</b> To move to a paid plan now, <Link href="/contact">write to us</Link>
          .
        </div>
        <div className="grid g2 mt16">
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>{usage.planName}</h3>
                <p>
                  {usage.endsAt
                    ? `${usage.ended ? 'Ended' : 'Ends'} ${formatDate(usage.endsAt)}`
                    : 'No end date'}
                </p>
              </div>
            </div>
            {limits}
          </section>
          {details}
        </div>
      </div>
    );
  }

  const price = current ? planPrice(current, currency) : null;
  return (
    <div className="wrap">
      <PageHead title="Usage and billing" sub="Your plan, usage this period and invoices." />
      <div className="grid g2">
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>Plan</h3>
            </div>
          </div>
          <div className="row between">
            <div>
              <b style={{ font: '600 22px var(--fd)' }}>{usage.planName}</b>
              {price ? (
                <p className="small muted">
                  {price.amount}
                  {price.per}
                  {price.tax ? ` ${price.tax}` : ''}
                </p>
              ) : null}
            </div>
            <span className="pill p-up">Active</span>
          </div>
          <div className="mt16">{limits}</div>
          <PeriodNote usage={usage} />
        </section>
        {details}
      </div>
    </div>
  );
}

const dayCount = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

function PeriodNote({ usage }: { usage: PlanUsage }) {
  if (!usage.periodStart || !usage.periodEnd) return null;
  return (
    <p className="small muted mt8">
      This month: {formatDate(usage.periodStart)} – {formatDate(usage.periodEnd)}. Reaching a limit stops new
      projects, prompts or audits only; tracking keeps running.
    </p>
  );
}

function PlansToMoveTo({
  plans,
  currency,
}: {
  plans: Parameters<typeof signupPlans>[0];
  currency: ReturnType<typeof currencyFor>;
}) {
  return (
    <div className={`grid ${plans.length > 2 ? 'g4' : 'g2'}`}>
      {plans.map((plan) => {
        const price = planPrice(plan, currency);
        return (
          <div key={plan.id} className="plancard" style={{ cursor: 'default' }}>
            <b>{plan.name}</b>
            <span className="pr">
              {price.amount}
              <small>{price.per}</small>
            </span>
            <span className="small muted">{plan.blurb}</span>
            <ul>
              {plan.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
            {price.tax ? <span className="small muted">{price.tax}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
