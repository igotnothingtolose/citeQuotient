import { atLimit, limitPrompt, remaining } from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireWorkspace } from '../../../../../../lib/workspaces/access';
import { WORKSPACE_MESSAGES } from '../../../../../../lib/workspaces/messages';
import { getPlanUsage, projectsUsed } from '../../../../../../lib/workspaces/plans';
import { listProjects } from '../../../../../../lib/workspaces/projects';
import { canManageBilling } from '../../../../../../lib/workspaces/roles';
import { Empty, PageHead } from '../../../../shell/parts';
import { SetupWizard } from './setup-wizard';

export const metadata: Metadata = { title: 'New project' };

/**
 * Guided project setup (step 07 section 4.2): Domain, Rivals, Aliases, Facts sheet and Prompts,
 * each checked or confirmed before tracking starts. A workspace at its project limit sees the
 * upgrade prompt instead (F8-08); a brand workspace that has its project goes to it.
 */
export default async function NewProjectPage(props: PageProps<'/w/[workspaceId]/projects/new'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/new`);
  const agency = workspace.type === 'agency';
  if (!agency) {
    const [project] = await listProjects(workspace.id);
    if (project) redirect(`/w/${workspace.id}/projects/${project.id}`);
  }
  const usage = await getPlanUsage(workspace.id);
  const title = agency ? 'New client project' : 'Set up your brand';
  const head = (
    <PageHead
      title={title}
      eyebrow={projectsUsed(usage)}
      sub="Guided setup. Every domain is checked before tracking starts, so nothing silently tracks the wrong site."
    />
  );
  const owner = canManageBilling(workspace.role);
  const plansLink = owner ? (
    <Link href={`/w/${workspace.id}/billing`} className="btn pri">
      See plans
    </Link>
  ) : null;
  const back = (
    <Link href={`/w/${workspace.id}/projects`} className="btn">
      {agency ? 'Back to all clients' : 'Back'}
    </Link>
  );

  // Setup would be refused at the end; say why before any of it is typed.
  let blocked: { title: string; text: string } | null = null;
  if (!usage.planId) {
    blocked = { title: 'Choose a plan first', text: WORKSPACE_MESSAGES.noPlan };
  } else if (usage.ended) {
    blocked = { title: 'This workspace’s plan has ended', text: WORKSPACE_MESSAGES.planEnded };
  } else if (atLimit(usage.limits.projects, usage.used.projects)) {
    const prompt = limitPrompt('projects', usage.limits.projects ?? 0, usage.planName ?? 'Your plan', agency);
    blocked = { title: prompt.title, text: prompt.body };
  }
  if (blocked) {
    return (
      <div className="wrap">
        {head}
        <div className="card">
          <Empty
            title={blocked.title}
            actions={
              <>
                {back}
                {plansLink}
              </>
            }
          >
            {blocked.text}
            {owner ? null : ' Only the workspace’s Owner can change its plan.'}
          </Empty>
        </div>
      </div>
    );
  }

  const daily = usage.limits.daily_prompts === null || usage.limits.daily_prompts > 0;
  return (
    <div className="wrap">
      {head}
      <SetupWizard
        workspaceId={workspace.id}
        agency={agency}
        room={{
          name: usage.planName ?? 'your plan',
          promptsLeft: remaining(usage.limits.prompts, usage.used.prompts),
          dailyLeft: daily ? remaining(usage.limits.daily_prompts, usage.used.daily_prompts) : 0,
          daily,
        }}
        billingHref={owner ? `/w/${workspace.id}/billing` : null}
      />
    </div>
  );
}
