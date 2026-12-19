import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { requireConsentedUser } from '../../../../lib/auth/session';
import { listMyWorkspaces } from '../../../../lib/workspaces/access';
import { countryOptions, parseCountry } from '../../../../lib/workspaces/countries';
import { WorkspaceForm } from './workspace-form';

export const metadata: Metadata = { title: 'Set up your workspace' };

/**
 * Sign-up's Workspace step (step 03 section 4.7; the prototype's sign-up, step 2): an agency or a
 * brand workspace, its name and its billing country. The creator becomes its Owner and chooses its
 * plan next (step 07). People who already have a workspace reach it from the workspace menu to
 * create another.
 */
export default async function NewWorkspacePage() {
  const user = await requireConsentedUser('/workspaces/new');
  const workspaces = await listMyWorkspaces(user.id);
  // Vercel says which country a request comes from; it only pre-selects the list.
  const guess = parseCountry((await headers()).get('x-vercel-ip-country'));
  return (
    <>
      {workspaces.length === 0 ? (
        <div className="steps">
          <span className="done">
            <i>✓</i>Account
          </span>
          <span className="on" aria-current="step">
            <i>2</i>Workspace
          </span>
          <span>
            <i>3</i>Plan
          </span>
          <span>
            <i>4</i>First audit
          </span>
        </div>
      ) : null}
      <div>
        <h1 className="auth-title">
          {workspaces.length === 0 ? 'Set up your workspace' : 'Create a workspace'}
        </h1>
        <p className="muted mt8">You can invite your team later. Seats are unlimited.</p>
      </div>
      <WorkspaceForm countries={countryOptions()} defaultCountry={guess ?? ''} />
      {workspaces[0] ? (
        <p className="small muted">
          <Link href={`/w/${workspaces[0].id}`}>Back to {workspaces[0].name}</Link>
        </p>
      ) : (
        <p className="small muted">
          Signed in as {user.email}. Invited to a workspace? Open the link in your invite email.
        </p>
      )}
    </>
  );
}
