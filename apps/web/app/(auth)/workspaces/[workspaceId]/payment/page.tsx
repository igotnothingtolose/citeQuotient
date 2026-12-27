import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { planChoices } from '../../../../../lib/billing/choices';
import { fetchBilling, placeOf } from '../../../../../lib/billing/read';
import { pagePanel } from '../../../../../lib/billing/standing';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { fetchPlans, firstPage } from '../../../../../lib/workspaces/plans';
import { detailsForm, PaymentPanel } from '../../../../(app)/w/[workspaceId]/billing/cards';
import { first } from '../../../params';
import { SignUpSteps } from '../steps';
import { PaymentForm } from './payment-form';

export const metadata: Metadata = { title: 'Payment' };

/**
 * Sign-up's payment (step 15; F8-09, F8-10; the prototype's sign-up, after its Plan step): what the plan
 * costs today, whom the invoice is made out to, and the way to Razorpay's page. That page opens in a tab of
 * its own, and this one says when the payment arrived and leads on to the first project.
 */
export default async function PaymentPage(props: PageProps<'/workspaces/[workspaceId]/payment'>) {
  const [{ workspaceId }, query] = await Promise.all([props.params, props.searchParams]);
  const { workspace, workspaces } = await requireWorkspace(workspaceId, `/workspaces/${workspaceId}/plan`);
  if (workspace.role !== 'owner' || workspace.status !== 'active') redirect(`/w/${workspace.id}`);
  const supabase = await createClient();
  const [plans, billing] = await Promise.all([fetchPlans(supabase), fetchBilling(supabase, workspace.id)]);
  const now = new Date();
  const panel = pagePanel(billing.checkouts, plans, now);
  const steps = workspaces.length === 1 ? <SignUpSteps paying /> : null;

  if (workspace.planId) {
    const plan = plans.find(({ id }) => id === workspace.planId);
    const next = `/w/${workspace.id}${plan ? firstPage(plan) : ''}`;
    if (panel?.tone !== 'acc') redirect(next);
    return (
      <>
        {steps}
        <h1 className="auth-title">Payment</h1>
        <PaymentPanel panel={panel} />
        <div className="row">
          <Link href={next} className="btn pri">
            Set up your first project
          </Link>
        </div>
      </>
    );
  }

  const annual = first(query.by) === 'year';
  const place = placeOf(workspace.billingCountry, billing);
  const plan = planChoices({
    type: workspace.type,
    plans,
    prices: billing.prices,
    offer: billing.offer,
    subscription: null,
    used: { projects: 0, prompts: 0, daily_prompts: 0 },
    place,
    now,
  }).find(({ planId }) => planId === first(query.plan));
  // The Plan step shows what was picked again.
  const back = `/workspaces/${workspace.id}/plan${plan ? `?plan=${plan.planId}&by=${annual ? 'year' : 'month'}` : ''}`;
  const waiting = panel !== null && panel.tone === 'info';
  if (!waiting && (!plan || !billing.offer.payments_open)) redirect(back);
  const india = workspace.billingCountry === 'IN';

  return (
    <>
      {steps}
      <div>
        <h1 className="auth-title">Payment</h1>
        <p className="muted mt8">
          {india
            ? 'Razorpay Subscriptions: UPI AutoPay, cards or e-mandates. Add a GSTIN for a GST invoice.'
            : 'Razorpay Subscriptions: a debit or credit card. Your invoice carries no GST, as an export.'}
        </p>
      </div>
      <PaymentPanel panel={panel} />
      {waiting || !plan ? (
        <div className="row">
          <Link href={back} className="btn">
            Choose another plan
          </Link>
        </div>
      ) : (
        <PaymentForm plan={plan} annual={annual} back={back} details={detailsForm(workspace, billing)} />
      )}
    </>
  );
}
