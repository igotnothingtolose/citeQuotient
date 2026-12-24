import { reportEmailWords } from '@cq/reports';
import { SAMPLE_MONTHLY } from '@cq/reports/sample';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { originFrom } from '../../../../../lib/auth/request';
import { reportsAddress } from '../../../../../lib/email/send';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { fetchBranding, namesUs } from '../../../../../lib/workspaces/branding';
import { brandingValues } from '../../../../../lib/workspaces/branding-rules';
import { fetchTeam } from '../../../../../lib/workspaces/flows';
import { getPlanUsage } from '../../../../../lib/workspaces/plans';
import { canManageTeam } from '../../../../../lib/workspaces/roles';
import { NoAccess, Notice, PageHead } from '../../../shell/parts';
import { BrandingForm, type BrandingSample } from './branding-form';

export const metadata: Metadata = { title: 'Branding' };

const words = reportEmailWords(SAMPLE_MONTHLY);
const SAMPLE: BrandingSample = {
  client: SAMPLE_MONTHLY.client,
  eyebrow: SAMPLE_MONTHLY.eyebrow,
  headline: SAMPLE_MONTHLY.headline,
  email: { subject: words.subject, text: `Hi Meera, ${words.ready}. ${words.sentence}` },
};

/**
 * What every report of an agency carries (F6-01, F1-13): its name, mark, colour and words, set once for
 * the workspace by its Owner or an Admin. A brand workspace reports to its own team, so it has no such page.
 */
export default async function BrandingPage(props: PageProps<'/w/[workspaceId]/branding'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/branding`);
  if (workspace.type !== 'agency') notFound();
  if (!canManageTeam(workspace.role))
    return (
      <NoAccess title="Branding">
        Only the workspace’s Owner and Admins set its branding. Ask one of them to help.
      </NoAccess>
    );

  const supabase = await createClient();
  const [branding, usage, team, requestHeaders] = await Promise.all([
    fetchBranding(supabase, workspace.id),
    getPlanUsage(workspace.id),
    fetchTeam(supabase, workspace.id),
    headers(),
  ]);
  if (!team.ok) throw new Error('The team could not be read');
  const owner = team.team.members.find((member) => member.role === 'owner');
  const name = branding?.display_name ?? workspace.name;
  const { host } = new URL(originFrom(requestHeaders));

  return (
    <div className="wrap">
      <PageHead
        title="Branding"
        sub={`Set once for the workspace. ${
          usage.whiteLabel
            ? `Every report, audit, PDF and client view link carries ${name}’s name, mark, colour and call to action, and ours appears ${namesUs(host) ? 'only in the web address' : 'nowhere'}.`
            : 'The name, mark, colour and call to action of every report, audit, PDF and client view link.'
        }`}
      />
      {usage.whiteLabel ? null : (
        <Notice tone="info" icon="info">
          Reports carry our branding on your current plan{usage.planName ? ` (${usage.planName})` : ''}. What
          is set here takes its place on a paid Agency plan.
        </Notice>
      )}
      <BrandingForm
        workspaceId={workspace.id}
        workspaceName={workspace.name}
        ownerEmail={owner?.email ?? null}
        address={reportsAddress()}
        host={host}
        sample={SAMPLE}
        start={brandingValues(branding)}
      />
    </div>
  );
}
