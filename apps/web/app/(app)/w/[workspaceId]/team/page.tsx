import type { Metadata } from 'next';
import { linkEmailsReady } from '../../../../../lib/email/send';
import { avatarColour, formatDate, initials } from '../../../../../lib/format';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { aheadOf } from '../../../../../lib/workspaces/ahead';
import { fetchTeam, inviteExpired } from '../../../../../lib/workspaces/flows';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, canManageTeam } from '../../../../../lib/workspaces/roles';
import { cancelInviteAction, removeMemberAction } from '../../../actions';
import { ConfirmButton } from '../../../shell/dialog';
import { Icon } from '../../../shell/icons';
import { NoAccess, PageHead } from '../../../shell/parts';
import { InviteButton, ResendInvite, RoleSelect } from './team-forms';

export const metadata: Metadata = { title: 'Team' };

function Person({ id, name, email }: { id: string; name: string | null; email: string }) {
  return (
    <div className="row nowrap">
      <span className="av" style={{ background: avatarColour(id) }} aria-hidden="true">
        {initials(name ?? email)}
      </span>
      <span>
        <b>{name ?? email}</b>
        {name ? (
          <>
            <br />
            <span className="small muted">{email}</span>
          </>
        ) : null}
      </span>
    </div>
  );
}

/**
 * The team (SP-04, SP-06): Owners and Admins invite people, set roles and remove anyone but the
 * Owner. Members do not see this page (step 03 testing instruction 3); the database refuses them
 * the team's data either way.
 */
export default async function TeamPage(props: PageProps<'/w/[workspaceId]/team'>) {
  const { workspaceId } = await props.params;
  // The database refuses the team to a Member; the page says so by their role, whatever it answers.
  const team = aheadOf({ workspaceId }, (supabase, ids) => fetchTeam(supabase, ids.workspaceId));
  const { user, workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/team`);
  if (!canManageTeam(workspace.role)) {
    return (
      <NoAccess title="Team">
        Only the workspace’s Owner and Admins manage the team. Ask one of them to help.
      </NoAccess>
    );
  }
  const result = await team;
  if (!result.ok) throw new Error('The team could not be read');
  const { members, invites } = result.team;
  const emailReady = linkEmailsReady();

  return (
    <div className="wrap">
      <PageHead
        title="Team"
        sub="Seats are unlimited on every plan. Sign-in with Google, an email magic link, or email and password."
        actions={
          workspace.status === 'active' ? (
            <InviteButton workspaceId={workspace.id} emailReady={emailReady} />
          ) : undefined
        }
      />
      <div className="tblwrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Note</th>
              <th>Last active</th>
              <th>
                <span className="sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              const name = member.full_name ?? member.email;
              const self = member.user_id === user.id;
              return (
                <tr key={member.user_id}>
                  <td>
                    <Person id={member.user_id} name={member.full_name} email={member.email} />
                  </td>
                  <td>
                    {member.role === 'owner' ? (
                      <span className="tag">Owner · billing</span>
                    ) : self ? (
                      <span className="tag">{ROLE_LABELS[member.role]}</span>
                    ) : (
                      <RoleSelect
                        workspaceId={workspace.id}
                        userId={member.user_id}
                        role={member.role}
                        name={name}
                      />
                    )}
                  </td>
                  <td className="small">
                    {self ? 'You · ' : ''}Joined {formatDate(member.joined_at)}
                    {member.status === 'suspended' ? ' · suspended' : ''}
                  </td>
                  <td className="small muted">
                    {member.last_sign_in_at
                      ? `Signed in ${formatDate(member.last_sign_in_at)}`
                      : 'Never signed in'}
                  </td>
                  <td>
                    {member.role === 'owner' || self ? null : (
                      <ConfirmButton
                        action={removeMemberAction}
                        fields={{ workspaceId: workspace.id, userId: member.user_id }}
                        label="Remove"
                        title={`Remove ${name}?`}
                        text={`${name} loses access to ${workspace.name} straight away. Their work in its projects stays.`}
                        confirm="Remove"
                        danger
                      />
                    )}
                  </td>
                </tr>
              );
            })}
            {invites.map((invite) => {
              const expired = inviteExpired(invite);
              return (
                <tr key={invite.id}>
                  <td>
                    <Person id={invite.id} name={null} email={invite.email} />
                  </td>
                  <td>
                    <span className="tag warn">{expired ? 'Invite expired' : 'Invite pending'}</span>{' '}
                    <span className="small muted">{ROLE_LABELS[invite.role]}</span>
                  </td>
                  <td className="small">
                    Sent {formatDate(invite.created_at)} · {expired ? 'expired' : 'expires'}{' '}
                    {formatDate(invite.expires_at)}
                  </td>
                  <td className="small muted">Invite pending</td>
                  <td>
                    <div className="row nowrap" style={{ gap: 6 }}>
                      {workspace.status === 'active' ? (
                        <ResendInvite workspaceId={workspace.id} inviteId={invite.id} />
                      ) : null}
                      <ConfirmButton
                        action={cancelInviteAction}
                        fields={{ workspaceId: workspace.id, inviteId: invite.id }}
                        label="Cancel"
                        title="Cancel this invite?"
                        text={`The link sent to ${invite.email} stops working.`}
                        confirm="Cancel invite"
                        danger
                      />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="grid g3 mt16">
        {(['owner', 'admin', 'member'] as const).map((role) => (
          <section key={role} className="card">
            <div className="card-h">
              <div className="t">
                <h3>{ROLE_LABELS[role]}</h3>
              </div>
            </div>
            <p className="small">{ROLE_DESCRIPTIONS[role]}</p>
          </section>
        ))}
      </div>
      <div className="banner info mt16">
        <Icon name="info" />
        <div className="t">
          <b>Client logins come later.</b> Until then, each client sees its own numbers through a live,
          view-only link. Single sign-on is planned for larger agencies.
        </div>
      </div>
    </div>
  );
}
