import { LANGUAGE_LABELS, MARKET_LABELS } from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { listProjects } from '../../../../../lib/workspaces/projects';
import { Icon } from '../../../shell/icons';
import { Empty, PageHead } from '../../../shell/parts';

export const metadata: Metadata = { title: 'All clients' };

/** "All clients": every client project of an agency (F2-01). A brand workspace goes to its one project. */
export default async function ProjectsPage(props: PageProps<'/w/[workspaceId]/projects'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects`);
  const projects = await listProjects(workspace.id);
  const agency = workspace.type === 'agency';
  if (!agency && projects[0]) redirect(`/w/${workspace.id}/projects/${projects[0].id}`);

  return (
    <div className="wrap">
      <PageHead
        title={agency ? 'All clients' : 'Your brand'}
        sub={
          agency
            ? 'Every client project in this workspace. Each project is one brand in one market and language.'
            : 'A brand workspace tracks one brand.'
        }
        actions={
          agency && projects.length > 0 ? (
            <Link href={`/w/${workspace.id}/projects/new`} className="btn pri">
              <Icon name="plus" size={16} />
              New client project
            </Link>
          ) : undefined
        }
      />
      {projects.length === 0 ? (
        <div className="card">
          <Empty
            title={agency ? 'No client projects yet' : 'Your brand isn’t set up yet'}
            actions={
              <Link href={`/w/${workspace.id}/projects/new`} className="btn pri">
                {agency ? 'Set up a client project' : 'Set up your brand'}
              </Link>
            }
          >
            {agency
              ? 'Each client project tracks one brand: its domain, aliases, rivals, facts and the prompts buyers ask. Guided setup checks each domain before tracking starts.'
              : 'Your project holds your domain, aliases, rivals, facts and the prompts buyers ask. Guided setup checks each domain before tracking starts.'}
          </Empty>
        </div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Client</th>
                <th>Market</th>
                <th>Language</th>
                <th>Prompts</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => (
                <tr key={project.id} className={project.status === 'active' ? undefined : 'dim'}>
                  <td>
                    <Link href={`/w/${workspace.id}/projects/${project.id}`} className="strong">
                      {project.name}
                    </Link>
                    <br />
                    <span className="small muted">{project.domain ?? 'No domain yet'}</span>
                  </td>
                  <td>{MARKET_LABELS[project.market]}</td>
                  <td>{LANGUAGE_LABELS[project.language]}</td>
                  <td className="num">{project.activePrompts}</td>
                  <td>
                    <span className={project.status === 'active' ? 'tag acc' : 'tag'}>
                      {project.status === 'active' ? 'Active' : 'Paused'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
