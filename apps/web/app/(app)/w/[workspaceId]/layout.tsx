import { MARKET_LABELS } from '@cq/core';
import { avatarColour, formatDate, initials } from '../../../../lib/format';
import { requireWorkspace } from '../../../../lib/workspaces/access';
import { listProjects } from '../../../../lib/workspaces/projects';
import {
  ROLE_LABELS,
  canDeleteWorkspace,
  canManageBilling,
  canManageTeam,
} from '../../../../lib/workspaces/roles';
import { CancelDeletion } from '../../settings-forms';
import '../../shell.css';
import { Notice } from '../../shell/parts';
import { Shell, type ShellWorkspace } from '../../shell/shell';

/**
 * Every page of a workspace (step 03 section 4.7). The person must be signed in, have agreed to the
 * current terms, and be an active member; any other workspace id is a 404.
 */
export default async function WorkspaceLayout(props: LayoutProps<'/w/[workspaceId]'>) {
  const { workspaceId } = await props.params;
  const { user, workspace, workspaces } = await requireWorkspace(workspaceId, `/w/${workspaceId}`);
  const projects = await listProjects(workspace.id);

  const summary = (candidate: typeof workspace): ShellWorkspace => ({
    id: candidate.id,
    name: candidate.name,
    type: candidate.type,
    roleLabel: ROLE_LABELS[candidate.role],
    colour: avatarColour(candidate.id),
    initials: initials(candidate.name),
  });

  const banner =
    workspace.status === 'deletion_scheduled' && workspace.deletionScheduledFor ? (
      <div className="wrap" style={{ paddingBottom: 0 }}>
        <Notice
          tone="bad"
          icon="warn"
          action={
            canDeleteWorkspace(workspace.role) ? <CancelDeletion workspaceId={workspace.id} /> : undefined
          }
        >
          <b>This workspace will be deleted on {formatDate(workspace.deletionScheduledFor)}.</b>{' '}
          {canDeleteWorkspace(workspace.role)
            ? 'You asked for it; you can cancel until then.'
            : 'The Owner asked for it and can cancel until then.'}
        </Notice>
      </div>
    ) : null;

  return (
    <Shell
      workspace={summary(workspace)}
      workspaces={workspaces.map(summary)}
      projects={projects.map((project) => ({
        id: project.id,
        name: project.name,
        detail: [project.domain, MARKET_LABELS[project.market]].filter(Boolean).join(' · '),
        colour: avatarColour(project.id),
        initials: initials(project.name),
      }))}
      canManageTeam={canManageTeam(workspace.role)}
      canManageBilling={canManageBilling(workspace.role)}
      me={{
        name: user.name ?? user.email,
        email: user.email,
        colour: avatarColour(user.id),
        initials: initials(user.name ?? user.email),
      }}
      banner={banner}
    >
      {props.children}
    </Shell>
  );
}
