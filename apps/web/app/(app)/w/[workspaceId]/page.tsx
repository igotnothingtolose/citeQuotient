import { redirect } from 'next/navigation';
import { auditsOnly, runsAudits } from '../../../../lib/audits/audits';
import { requireWorkspace } from '../../../../lib/workspaces/access';
import { getPlanUsage } from '../../../../lib/workspaces/plans';
import { listProjects } from '../../../../lib/workspaces/projects';

/**
 * A workspace opens on its clients (agency) or on its one project (brand); a brand on the Free plan,
 * which holds no project, opens on its audits.
 */
export default async function WorkspaceHome(props: PageProps<'/w/[workspaceId]'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}`);
  const base = `/w/${workspace.id}`;
  if (workspace.type === 'brand') {
    const [projects, usage] = await Promise.all([listProjects(workspace.id), getPlanUsage(workspace.id)]);
    if (projects[0]) redirect(`${base}/projects/${projects[0].id}`);
    if (auditsOnly(usage) && runsAudits(workspace, usage)) redirect(`${base}/audits`);
  }
  redirect(`${base}/projects`);
}
