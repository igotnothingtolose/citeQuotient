import type { Metadata } from 'next';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { requireProject } from '../../../../../../../lib/workspaces/projects';
import { Empty, PageHead } from '../../../../../shell/parts';

export const metadata: Metadata = { title: 'Fix list' };

export default async function FixesPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/fixes'>) {
  const { workspaceId, projectId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/${projectId}/fixes`);
  const project = await requireProject(workspace.id, projectId);
  return (
    <div className="wrap">
      <PageHead title="Fix list" sub={`What to change so AI answers name ${project.name} more often.`} />
      <div className="card">
        <Empty title="No fixes yet">
          The fix list turns competitor and source gaps into tasks: pages to update, facts to correct and
          sources to earn. It arrives with gap analysis.
        </Empty>
      </div>
    </div>
  );
}
