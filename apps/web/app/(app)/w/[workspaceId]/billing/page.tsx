import { isLive } from '@cq/billing';
import { daysLeft } from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { planChoices } from '../../../../../lib/billing/choices';
import { fetchDataCopy } from '../../../../../lib/billing/export';
import { fetchInvoices } from '../../../../../lib/billing/invoices';
import { fetchBilling, placeOf } from '../../../../../lib/billing/read';
import { pagePanel, planStanding } from '../../../../../lib/billing/standing';
import { canReadFiles } from '../../../../../lib/storage';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { fetchPlans, getPlanUsage, planDay, type WorkspaceUsage } from '../../../../../lib/workspaces/plans';
import { canManageBilling } from '../../../../../lib/workspaces/roles';
import { NoAccess, Notice, PageHead } from '../../../shell/parts';
import { DetailsCard, detailsForm, PaymentPanel, PlanCard } from './cards';
import { ChoosePlan } from './change-plan';
import { DataCard } from './data-card';
import { InvoicesCard } from './invoices-card';
import { UsageCard } from './usage-card';

export const metadata: Metadata = { title: 'Usage and billing' };

/**
 * Usage and billing (step 15; F8-07 to F8-15): the Owner's page (SP-04), with the usage meter, the plan and
 * how it is paid, who the invoices are made out to, the invoices themselves, and the copy of its data. A
 * workspace that pays for no plan now, on a trial or after one stopped, sees the plans to choose from first, as
 * the prototype's trial billing page does.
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
  const supabase = await createClient();
  const now = new Date();
  // Without our storage there is nothing to download.
  const files = canReadFiles();
  const [usage, plans, billing, lines, copy] = await Promise.all([
    getPlanUsage(workspace.id),
    fetchPlans(supabase),
    fetchBilling(supabase, workspace.id),
    fetchInvoices(supabase, workspace.id),
    files ? fetchDataCopy(supabase, workspace.id, now) : null,
  ]);
  const { offer, subscription, details, checkouts } = billing;
  const place = placeOf(workspace.billingCountry, billing);
  const choices = planChoices({
    type: workspace.type,
    plans,
    prices: billing.prices,
    offer,
    subscription,
    used: usage.used,
    place,
    now,
  });

  const meter = <UsageCard usage={usage} agency={workspace.type === 'agency'} now={now} />;
  const detailsCard = <DetailsCard workspace={workspace} billing={billing} place={place} />;
  const panel = <PaymentPanel panel={pagePanel(checkouts, plans, now)} />;
  // They stay after a plan has ended: the books of whoever paid need them.
  const invoices = lines.length > 0 ? <InvoicesCard lines={lines} canDownload={files} /> : null;
  const data = copy ? <DataCard workspaceId={workspace.id} copy={copy} /> : null;

  if (!usage.planId || !subscription) {
    return (
      <Page title="Usage and billing" sub="Your plan, usage this period and invoices.">
        {panel}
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
          {detailsCard}
        </div>
        {invoices}
      </Page>
    );
  }

  const paying = subscription.price_minor !== null && isLive(subscription.status);
  if (!paying && usage.kind !== 'custom') {
    const { title, sub } = choosing(usage, now);
    return (
      <Page title={title} sub={sub}>
        {panel}
        <ChoosePlan
          workspaceId={workspace.id}
          plans={choices}
          start={{ planId: subscription.price_minor === null ? null : subscription.plan_id, interval: null }}
          open={offer.payments_open}
          details={details ? null : detailsForm(workspace, billing)}
        />
        {offer.payments_open ? null : (
          <div className="callout mt16 small">
            <b>Payment is not open yet.</b> To move to a paid plan now,{' '}
            <Link href="/contact">write to us</Link>.
          </div>
        )}
        <div className="grid g2 mt16">
          {meter}
          {detailsCard}
        </div>
        {invoices}
        {data}
      </Page>
    );
  }

  const byLink = offer.currency === 'INR' ? choices.find((choice) => choice.byLink)?.byLink : undefined;
  return (
    <Page title="Usage and billing" sub="Your plan, usage this period and invoices.">
      {panel}
      <div className="grid g2">
        {meter}
        <div className="stack">
          <PlanCard
            workspaceId={workspace.id}
            standing={planStanding({ subscription, plans, checkouts, place, now })}
            plans={choices}
            current={{ planId: subscription.plan_id, interval: subscription.interval }}
            rupees={offer.currency === 'INR'}
            copy={copy}
          />
          {detailsCard}
        </div>
      </div>
      {invoices}
      {data}
      {byLink && workspace.type === 'agency' ? (
        <div className="mt16">
          <Notice tone="info" icon="info">
            <b>About Agency Growth in INR.</b> {byLink.why} Annual prepay, or a monthly invoice with a payment
            link, avoids that.
          </Notice>
        </div>
      ) : null}
    </Page>
  );
}

const Page = ({ title, sub, children }: { title: string; sub: string; children: ReactNode }) => (
  <div className="wrap">
    <PageHead title={title} sub={sub} />
    {children}
  </div>
);

const dayCount = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** What a workspace that pays for no plan now is told above the plans. */
function choosing(usage: WorkspaceUsage, now: Date): { readonly title: string; readonly sub: string } {
  const title = 'Choose a plan';
  if (usage.kind === 'free')
    return {
      title: 'Usage and billing',
      sub: `You’re on ${usage.planName}. A paid plan adds tracking every week.`,
    };
  const kept = usage.closesAt ? `Your data is kept until ${planDay(usage.closesAt)}` : 'Your data is kept';
  if (usage.status === 'paused')
    return {
      title,
      sub: `Tracking is paused${usage.pausedAt ? ` since ${planDay(usage.pausedAt)}` : ''}: the renewal of ${usage.planName} was not paid. ${kept}; choose a plan to go on where you stopped.`,
    };
  if (usage.status === 'cancelled')
    return { title, sub: `${usage.planName} has ended. ${kept}; choose a plan to go on where you stopped.` };
  const name = usage.kind === 'pilot' ? 'pilot' : 'trial';
  return {
    title,
    sub:
      usage.ended || !usage.endsAt
        ? `Your ${name} has ended. Tracking is paused; your projects and prompts are kept for when you choose a plan.`
        : `${dayCount(daysLeft(usage.endsAt, now))} left in your ${name}. Your projects and prompts stay when you choose a plan.`,
  };
}
