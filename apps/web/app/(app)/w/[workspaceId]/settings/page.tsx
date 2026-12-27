import type { Metadata } from 'next';
import Link from 'next/link';
import { formatDate, formatDateTime } from '../../../../../lib/format';
import { fetchProjectsOfReports } from '../../../../../lib/reports/reads';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { auditNames, describeAuditEntry } from '../../../../../lib/workspaces/audit';
import { countryName } from '../../../../../lib/workspaces/countries';
import { fetchTeam } from '../../../../../lib/workspaces/flows';
import { listProjects } from '../../../../../lib/workspaces/projects';
import { ROLE_LABELS, canDeleteWorkspace, canManageTeam } from '../../../../../lib/workspaces/roles';
import { DeleteWorkspace } from '../../../settings-forms';
import { PageHead } from '../../../shell/parts';

export const metadata: Metadata = { title: 'Settings' };

/** How many audit-log entries the page shows, newest first. */
const AUDIT_ENTRIES = 50;

/**
 * The workspace's details, "Delete this workspace" for the Owner (SP-33, section 4.6), and the
 * audit log for Owners and Admins (SP-32). Alert channels join this page with their feature.
 */
export default async function SettingsPage(props: PageProps<'/w/[workspaceId]/settings'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/settings`);
  const supabase = await createClient();
  const showLog = canManageTeam(workspace.role);
  const [log, team, projects] = showLog
    ? await Promise.all([
        supabase
          .from('audit_log')
          .select('id, actor_id, action, entity_id, details, created_at')
          .eq('workspace_id', workspace.id)
          .order('id', { ascending: false })
          .limit(AUDIT_ENTRIES),
        fetchTeam(supabase, workspace.id),
        listProjects(workspace.id),
      ])
    : [null, null, []];
  if (log?.error) throw new Error(`The audit log could not be read: ${log.error.message}`);
  const clients = new Map(projects.map((project) => [project.id, project.name]));
  // An entry about a report keeps its id: the client's name comes by way of its project.
  const reports = await fetchProjectsOfReports(
    supabase,
    (log?.data ?? []).flatMap((entry) =>
      entry.action.startsWith('report.') && entry.entity_id && !clients.has(entry.entity_id)
        ? [entry.entity_id]
        : [],
    ),
  );
  const names = auditNames(
    log?.data ?? [],
    new Map([
      ...clients,
      ...[...reports].flatMap(([id, projectId]) => {
        const name = clients.get(projectId);
        return name === undefined ? [] : [[id, name] as const];
      }),
      ...(team?.ok
        ? team.team.members.map((member) => [member.user_id, member.full_name ?? member.email] as const)
        : []),
    ]),
  );
  const scheduled = workspace.status === 'deletion_scheduled' && workspace.deletionScheduledFor;

  return (
    <div className="wrap">
      <PageHead title="Settings" sub="This workspace’s details." />
      <div className="grid g2">
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>Workspace</h3>
            </div>
          </div>
          <dl className="kv">
            <dt>Name</dt>
            <dd>{workspace.name}</dd>
            <dt>Type</dt>
            <dd>{workspace.type === 'agency' ? 'Agency: client projects' : 'Brand: one project'}</dd>
            <dt>Billing country</dt>
            <dd>{countryName(workspace.billingCountry)}</dd>
            <dt>Created</dt>
            <dd>{formatDate(workspace.createdAt)}</dd>
            <dt>Your role</dt>
            <dd>{ROLE_LABELS[workspace.role]}</dd>
          </dl>
        </section>
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>Delete this workspace</h3>
              <p>Deletion happens 30 days after the Owner asks, and the Owner can cancel until then.</p>
            </div>
          </div>
          {scheduled ? (
            <p>
              <b>Deletion is scheduled for {formatDate(scheduled)}.</b>{' '}
              {canDeleteWorkspace(workspace.role) ? (
                <>
                  Cancel it from the banner above if you change your mind. Until then you can{' '}
                  <Link href={`/w/${workspace.id}/billing#your-data`}>download a copy of your data</Link>.
                </>
              ) : (
                'Ask the Owner if this workspace should stay.'
              )}
            </p>
          ) : canDeleteWorkspace(workspace.role) ? (
            <DeleteWorkspace workspaceId={workspace.id} name={workspace.name} />
          ) : (
            <p className="small muted">Only the workspace’s Owner can delete it.</p>
          )}
        </section>
      </div>
      {showLog && log ? (
        <section className="card mt16">
          <div className="card-h">
            <div className="t">
              <h3>Audit log</h3>
              <p>
                Who joined, changed roles, was invited or removed; what changed in the plan, the branded
                prompts, the fix list, client reports and the client view links; and deletion requests.
                Entries cannot be changed or removed. The latest {AUDIT_ENTRIES} are shown.
              </p>
            </div>
          </div>
          {log.data.length === 0 ? (
            <p className="small muted">No entries yet.</p>
          ) : (
            <div className="tblwrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>What happened</th>
                  </tr>
                </thead>
                <tbody>
                  {log.data.map((entry) => (
                    <tr key={entry.id}>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                        {formatDateTime(entry.created_at)}
                      </td>
                      <td>{describeAuditEntry(entry, names)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
