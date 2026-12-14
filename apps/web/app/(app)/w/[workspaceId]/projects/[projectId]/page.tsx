import { ENGINES, ENGINE_LABELS, LANGUAGE_LABELS, MARKET_LABELS } from '@cq/core';
import type { Metadata } from 'next';
import { requireWorkspace } from '../../../../../../lib/workspaces/access';
import { requireProject } from '../../../../../../lib/workspaces/projects';
import { Empty, PageHead } from '../../../../shell/parts';

export const metadata: Metadata = { title: 'Overview' };

const engineNames = ENGINES.map((engine) => ENGINE_LABELS[engine]);
const engineList = `${engineNames.slice(0, -1).join(', ')} and ${engineNames.at(-1)}`;

/** A project's overview. Its numbers arrive with tracking; until then it says so (SP-35). */
export default async function ProjectOverview(props: PageProps<'/w/[workspaceId]/projects/[projectId]'>) {
  const { workspaceId, projectId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/${projectId}`);
  const project = await requireProject(workspace.id, projectId);
  return (
    <div className="wrap">
      <PageHead
        eyebrow={[project.domain, MARKET_LABELS[project.market], LANGUAGE_LABELS[project.language]]
          .filter(Boolean)
          .join(' · ')}
        title={project.name}
        sub={`${project.activePrompts} active ${project.activePrompts === 1 ? 'prompt' : 'prompts'}`}
      />
      <div className="card">
        <Empty title="Not checked yet">
          Weekly tracking shows how often {engineList} name {project.name}, who they name instead and which
          sources they cite, each number with its range across runs and its run count. Nothing has been
          checked for this project yet.
        </Empty>
      </div>
    </div>
  );
}
