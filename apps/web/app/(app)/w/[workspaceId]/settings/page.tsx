import type { Metadata } from 'next';
import { formatDate, formatDateTime } from '../../../../../lib/format';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace, type WorkspaceSummary } from '../../../../../lib/workspaces/access';
import { auditNames, describeAuditEntry } from '../../../../../lib/workspaces/audit';
import { fetchBranding } from '../../../../../lib/workspaces/branding';
import { brandingValues } from '../../../../../lib/workspaces/branding-rules';
import { countryName } from '../../../../../lib/workspaces/countries';
import { fetchTeam } from '../../../../../lib/workspaces/flows';
import { getPlanUsage } from '../../../../../lib/workspaces/plans';
import { ROLE_LABELS, canDeleteWorkspace, canManageTeam } from '../../../../../lib/workspaces/roles';
import { DeleteWorkspace } from '../../../settings-forms';
import { PageHead } from '../../../shell/parts';
import { BrandingForm } from './branding-form';

export const metadata: Metadata = { title: 'Settings' };

/** How many audit-log entries the page shows, newest first. */
const AUDIT_ENTRIES = 50;

/**
 * The workspace's details, "Delete this workspace" for the Owner (SP-33, section 4.6), and the
 * audit log for Owners and Admins (SP-32). An agency also sets what its reports carry (F1-13). Alert
 * channels and report schedules join this page with their features.
 */
export default async function SettingsPage(props: PageProps<'/w/[workspaceId]/settings'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/settings`);
  const supabase = await createClient();
  const agency = workspace.type === 'agency';
  const showLog = canManageTeam(workspace.role);
  const [log, team] = showLog
    ? await Promise.all([
        supabase
          .from('audit_log')
          .select('id, actor_id, action, entity_id, details, created_at')
          .eq('workspace_id', workspace.id)
          .order('id', { ascending: false })
          .limit(AUDIT_ENTRIES),
        fetchTeam(supabase, workspace.id),
      ])
    : [null, null];
  if (log?.error) throw new Error(`The audit log could not be read: ${log.error.message}`);
  const names = auditNames(
    log?.data ?? [],
    new Map(
      team?.ok
        ? team.team.members.map((member) => [member.user_id, member.full_name ?? member.email] as const)
        : [],
    ),
  );
  const scheduled = workspace.status === 'deletion_scheduled' && workspace.deletionScheduledFor;

  return (
    <div className="wrap">
      <PageHead
        title="Settings"
        sub={`This workspace’s details${agency ? ' and the branding on its reports' : ''}. Alert channels and report schedules come later.`}
      />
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
              {canDeleteWorkspace(workspace.role)
                ? 'Cancel it from the banner above if you change your mind.'
                : 'Ask the Owner if this workspace should stay.'}
            </p>
          ) : canDeleteWorkspace(workspace.role) ? (
            <DeleteWorkspace workspaceId={workspace.id} name={workspace.name} />
          ) : (
            <p className="small muted">Only the workspace’s Owner can delete it.</p>
          )}
        </section>
      </div>
      {agency ? <ReportBranding workspace={workspace} /> : null}
      {showLog && log ? (
        <section className="card mt16">
          <div className="card-h">
            <div className="t">
              <h3>Audit log</h3>
              <p>
                Who joined, changed roles, was invited or removed, and deletion requests. Entries cannot be
                changed or removed. The latest {AUDIT_ENTRIES} are shown.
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

/** What an agency's reports carry: set by an Owner or an Admin, once for the workspace (F1-13). */
async function ReportBranding({ workspace }: { workspace: WorkspaceSummary }) {
  const may = canManageTeam(workspace.role);
  const [branding, usage] = await Promise.all([
    createClient().then((supabase) => fetchBranding(supabase, workspace.id)),
    getPlanUsage(workspace.id),
  ]);
  const name = branding?.display_name ?? workspace.name;
  return (
    <section className="card mt16" id="branding">
      <div className="card-h">
        <div className="t">
          <h3>Report branding</h3>
          <p>
            {usage.whiteLabel
              ? `Set once for the workspace. Every report from now on, its link and its PDF carry ${name}’s name, mark, colour and call to action, and ours appears nowhere.`
              : `Reports carry our branding on your current plan${usage.planName ? ` (${usage.planName})` : ''}. What is set here takes its place on a paid Agency plan.`}
          </p>
        </div>
      </div>
      {may ? (
        <BrandingForm
          workspaceId={workspace.id}
          workspaceName={workspace.name}
          start={brandingValues(branding)}
        />
      ) : (
        <p className="small muted">The workspace’s Owner and Admins set it.</p>
      )}
    </section>
  );
}
