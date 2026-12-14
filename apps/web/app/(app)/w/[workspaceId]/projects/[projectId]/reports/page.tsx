import type { Metadata } from 'next';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { requireProject } from '../../../../../../../lib/workspaces/projects';
import { Empty, PageHead } from '../../../../../shell/parts';

export const metadata: Metadata = { title: 'Reports' };

export default async function ReportsPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/reports'>) {
  const { workspaceId, projectId } = await props.params;
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/reports`,
  );
  const project = await requireProject(workspace.id, projectId);
  return (
    <div className="wrap">
      <PageHead title="Reports" sub={`Reports for ${project.name}.`} />
      <div className="card">
        <Empty title="No reports yet">
          White-label reports, with every number’s range and run count, will be listed here once reporting
          arrives.
        </Empty>
      </div>
    </div>
  );
}
