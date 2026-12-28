import { MARKET_LABELS } from '@cq/core';
import Link from 'next/link';
import { openCounts, openIn } from '../../../../lib/alerts/reads';
import { auditsOnly, hasAudits, runsAudits } from '../../../../lib/audits/audits';
import { avatarColour, formatDate, initials } from '../../../../lib/format';
import { fetchOpenFixes } from '../../../../lib/sources/reads';
import { createClient } from '../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../lib/workspaces/access';
import { aheadOf } from '../../../../lib/workspaces/ahead';
import { getPlanUsage, planLabel, planNotice, projectsUsed } from '../../../../lib/workspaces/plans';
import { listProjects } from '../../../../lib/workspaces/projects';
import {
  ROLE_LABELS,
  canDeleteWorkspace,
  canManageBilling,
  canManageTeam,
} from '../../../../lib/workspaces/roles';
import { CancelDeletion } from '../../settings-forms';
import '../../shell.css';
import '../../tracking.css';
import { Notice } from '../../shell/parts';
import { Shell, type ShellWorkspace } from '../../shell/shell';

/**
 * Every page of a workspace (step 03 section 4.7). The person must be signed in, have agreed to the
 * current terms, and be an active member; any other workspace id is a 404. A banner says when the
 * workspace has no plan yet, how long a trial or pilot has left or that it has ended (step 07 sections
 * 4.1 and 4.8), and that a renewal was not paid or tracking has stopped (step 15 section 4.8).
 */
export default async function WorkspaceLayout(props: LayoutProps<'/w/[workspaceId]'>) {
  const { workspaceId } = await props.params;
  const reads = aheadOf({ workspaceId }, (supabase, ids) =>
    Promise.all([
      listProjects(ids.workspaceId),
      getPlanUsage(ids.workspaceId),
      fetchOpenFixes(supabase, ids.workspaceId),
      openCounts(ids.workspaceId),
    ]),
  );
  const { user, workspace, workspaces } = await requireWorkspace(workspaceId, `/w/${workspaceId}`);
  const supabase = await createClient();
  const [projects, usage, openFixes, openAlerts] = await reads;
  const showAudits = runsAudits(workspace, usage) || (await hasAudits(supabase, workspace.id));
  const now = new Date();
  const isOwner = workspace.role === 'owner';
  const notice = planNotice(usage, now, isOwner);

  const summary = (candidate: typeof workspace): ShellWorkspace => ({
    id: candidate.id,
    name: candidate.name,
    type: candidate.type,
    roleLabel: ROLE_LABELS[candidate.role],
    colour: avatarColour(candidate.id),
    initials: initials(candidate.name),
  });

  const deletion =
    workspace.status === 'deletion_scheduled' && workspace.deletionScheduledFor ? (
      <Notice
        tone="bad"
        icon="warn"
        action={
          canDeleteWorkspace(workspace.role) ? <CancelDeletion workspaceId={workspace.id} /> : undefined
        }
      >
        <b>This workspace will be deleted on {formatDate(workspace.deletionScheduledFor)}.</b> Tracking,
        reports and alerts have stopped.{' '}
        {canDeleteWorkspace(workspace.role)
          ? 'You asked for it; you can cancel until then.'
          : 'The Owner asked for it and can cancel until then.'}
      </Notice>
    ) : null;
  // A workspace without a plan goes to sign-up's Plan step; one on a trial or pilot to billing.
  const planHref = usage.planId ? `/w/${workspace.id}/billing` : `/workspaces/${workspace.id}/plan`;
  const plan =
    notice && workspace.status === 'active' ? (
      <Notice
        tone={notice.tone}
        icon={notice.icon}
        action={
          notice.button ? (
            <Link href={planHref} className="btn sm">
              {notice.button}
            </Link>
          ) : undefined
        }
      >
        <b>{notice.title}</b> {notice.text}
      </Notice>
    ) : null;
  const banner =
    deletion || plan ? (
      <div className="wrap stack" style={{ paddingBottom: 0 }}>
        {deletion}
        {plan}
      </div>
    ) : null;

  return (
    <Shell
      workspace={{ ...summary(workspace), planLabel: planLabel(usage, now) }}
      workspaces={workspaces.map(summary)}
      projects={projects.map((project) => ({
        id: project.id,
        name: project.name,
        detail: [project.domain, MARKET_LABELS[project.market]].filter(Boolean).join(' · '),
        colour: avatarColour(project.id),
        initials: initials(project.name),
        openFixes: openFixes.get(project.id) ?? 0,
      }))}
      canManageTeam={canManageTeam(workspace.role)}
      canManageBilling={canManageBilling(workspace.role)}
      showAudits={showAudits}
      brandToSetUp={workspace.type === 'brand' && projects.length === 0 && !auditsOnly(usage)}
      projectsUsed={projectsUsed(usage)}
      openAlerts={openIn(openAlerts, projects)}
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
