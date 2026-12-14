import type { Metadata } from 'next';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { countryName } from '../../../../../lib/workspaces/countries';
import { canManageBilling } from '../../../../../lib/workspaces/roles';
import { NoAccess, PageHead } from '../../../shell/parts';

export const metadata: Metadata = { title: 'Usage and billing' };

/**
 * Usage and billing: the Owner's page (SP-04). Plans arrive with guided onboarding (step 07) and
 * payments, usage and invoices with billing (step 15); until then it says what is set.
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
            <b>No plan yet.</b> Nothing is charged.
          </p>
          <p className="small muted mt8">Plans, usage meters and payment arrive with billing.</p>
        </section>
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
            <dt>Invoices</dt>
            <dd>None yet</dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
