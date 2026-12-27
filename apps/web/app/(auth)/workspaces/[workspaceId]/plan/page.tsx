import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { planChoices } from '../../../../../lib/billing/choices';
import { fetchBilling, placeOf } from '../../../../../lib/billing/read';
import { pagePanel } from '../../../../../lib/billing/standing';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { fetchPlans, signupPlans, trialPlan } from '../../../../../lib/workspaces/plans';
import { PaymentPanel } from '../../../../(app)/w/[workspaceId]/billing/cards';
import { first } from '../../../params';
import { SignUpSteps } from '../steps';
import { PlanForm } from './plan-form';

export const metadata: Metadata = { title: 'Choose a plan' };

/**
 * Sign-up's Plan step (step 07 section 4.1; the prototype's sign-up, step 3): the 14-day trial with
 * no card and one project, or a plan. The trial and the Free plan start at once, each with an audit
 * (step 10); a paid plan goes on to its payment (step 15), or cannot be chosen until payment is open.
 * Only the Owner chooses, once; anyone else, or a workspace that has a plan, goes to the workspace.
 */
export default async function ChoosePlanPage(props: PageProps<'/workspaces/[workspaceId]/plan'>) {
  const [{ workspaceId }, query] = await Promise.all([props.params, props.searchParams]);
  const { workspace, workspaces } = await requireWorkspace(workspaceId, `/workspaces/${workspaceId}/plan`);
  if (workspace.planId || workspace.role !== 'owner' || workspace.status !== 'active') {
    redirect(`/w/${workspace.id}`);
  }
  const supabase = await createClient();
  const [plans, billing] = await Promise.all([fetchPlans(supabase), fetchBilling(supabase, workspace.id)]);
  const { offer, prices, checkouts } = billing;
  const now = new Date();
  const free = signupPlans(plans, workspace.type).find((plan) => plan.kind === 'free');
  return (
    <>
      {workspaces.length === 1 ? <SignUpSteps /> : null}
      <div>
        <h1 className="auth-title">Start with a trial, or pick a plan</h1>
      </div>
      {/* Somebody who went back while Razorpay's page is open can still go on to it. */}
      <PaymentPanel panel={pagePanel(checkouts, plans, now)} />
      <PlanForm
        workspaceId={workspace.id}
        trial={trialPlan(plans) ?? null}
        free={free ?? null}
        plans={planChoices({
          type: workspace.type,
          plans,
          prices,
          offer,
          subscription: null,
          used: { projects: 0, prompts: 0, daily_prompts: 0 },
          place: placeOf(workspace.billingCountry, billing),
          now,
        })}
        open={offer.payments_open}
        start={{ planId: first(query.plan) ?? null, annual: first(query.by) === 'year' }}
      />
      <p className="small muted">
        <Link href={`/w/${workspace.id}`}>Decide later</Link>: {workspace.name} waits, without projects, until
        it has a plan.
      </p>
    </>
  );
}
