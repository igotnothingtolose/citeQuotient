import { redirect } from 'next/navigation';
import { requireWorkspace } from '../../../../lib/workspaces/access';
import { listProjects } from '../../../../lib/workspaces/projects';

/** A workspace opens on its clients (agency) or on its one project (brand). */
export default async function WorkspaceHome(props: PageProps<'/w/[workspaceId]'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}`);
  const [project] = workspace.type === 'brand' ? await listProjects(workspace.id) : [];
  redirect(project ? `/w/${workspace.id}/projects/${project.id}` : `/w/${workspace.id}/projects`);
}
