import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { currencyFor, fetchPlans, signupPlans, trialPlan } from '../../../../../lib/workspaces/plans';
import { PlanForm } from './plan-form';

export const metadata: Metadata = { title: 'Choose a plan' };

/**
 * Sign-up's Plan step (step 07 section 4.1; the prototype's sign-up, step 3): the 14-day trial with
 * no card and one project, or a plan. The trial and the Free plan start at once, each with an audit
 * (step 10); paid plans start with payment,
 * which billing adds (step 15), so they are shown with their prices and cannot be chosen yet. Only
 * the Owner chooses, once; anyone else, or a workspace that has a plan, goes to the workspace.
 */
export default async function ChoosePlanPage(props: PageProps<'/workspaces/[workspaceId]/plan'>) {
  const { workspaceId } = await props.params;
  const { workspace, workspaces } = await requireWorkspace(workspaceId, `/workspaces/${workspaceId}/plan`);
  if (workspace.planId || workspace.role !== 'owner' || workspace.status !== 'active') {
    redirect(`/w/${workspace.id}`);
  }
  const plans = await fetchPlans(await createClient());
  const offered = signupPlans(plans, workspace.type);
  const trial = trialPlan(plans);
  const firstWorkspace = workspaces.length === 1;
  return (
    <>
      {firstWorkspace ? (
        <div className="steps">
          <span className="done">
            <i>✓</i>Account
          </span>
          <span className="done">
            <i>✓</i>Workspace
          </span>
          <span className="on" aria-current="step">
            <i>3</i>Plan
          </span>
          <span>
            <i>4</i>First audit
          </span>
        </div>
      ) : null}
      <div>
        <h1 className="auth-title">Start with a trial, or pick a plan</h1>
      </div>
      <PlanForm
        workspaceId={workspace.id}
        trial={trial ?? null}
        plans={offered}
        currency={currencyFor(workspace.billingCountry, plans)}
      />
      <p className="small muted">
        <Link href={`/w/${workspace.id}`}>Decide later</Link>: {workspace.name} waits, without projects, until
        it has a plan.
      </p>
    </>
  );
}
