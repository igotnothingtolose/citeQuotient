/**
 * What the workspace screens say when something is refused. The database's errors carry a hint
 * (the access rules migration); people see these words instead, never the database's own.
 */
export const WORKSPACE_MESSAGES = {
  unavailable: 'We could not do that just now. Try again in a minute.',
  signedOut: 'Your session has ended. Sign in again.',
  notAdmin: 'Only the workspace’s Owner and Admins can do that.',
  notOwner: 'Only the workspace’s Owner can do that.',
  notYours: 'That workspace is not one of yours.',
  workspaceType: 'Choose Agency or Brand.',
  workspaceName: 'Enter a name of up to 120 characters.',
  billingCountry: 'Choose the country you will be billed in.',
  inviteEmails: 'Enter at least one email address.',
  inviteTooMany: 'Invite up to 20 people at a time.',
  inviteRole: 'Choose Member or Admin.',
  deletionScheduled: 'This workspace is scheduled for deletion, so it cannot take new people.',
  emailNotSetUp: 'Invite emails are not set up on this server yet, so invites cannot be sent.',
  deletionAlreadyScheduled: 'Deletion is already scheduled.',
  deletionNotScheduled: 'No deletion is scheduled.',
  inviteNotPending: 'That invite is no longer pending: it was accepted or cancelled.',
  memberNotFound: 'That person is no longer in this workspace.',
  removeSelf: 'You cannot remove yourself. Ask the Owner or another Admin.',
  ownerUntouchable: 'Nobody can change or remove the Owner.',
  inviteInvalid: 'This invite link is not valid. Ask the person who invited you to send a new one.',
  inviteUsed: 'This invite has already been used. If you accepted it, the workspace is in your list.',
  inviteExpired: 'This invite has expired. Ask the person who invited you to send a new one.',
  inviteWrongEmail:
    'This invite was sent to a different email address. Sign out, then sign in or create an account with the address it was sent to.',
  promptText: 'Enter the prompt, up to 500 characters.',
  promptNotFound: 'That prompt is not in this project.',
  promptSuperseded: 'Someone edited this prompt since you opened it. Reload to see the new version.',
} as const;

/** The message for a database error, by the hint the access rules attach to it. */
export function messageForHint(hint: string | undefined): string {
  switch (hint) {
    case 'not_signed_in':
      return WORKSPACE_MESSAGES.signedOut;
    case 'not_admin':
      return WORKSPACE_MESSAGES.notAdmin;
    case 'not_owner':
      return WORKSPACE_MESSAGES.notOwner;
    case 'deletion_already_scheduled':
      return WORKSPACE_MESSAGES.deletionAlreadyScheduled;
    case 'deletion_not_scheduled':
      return WORKSPACE_MESSAGES.deletionNotScheduled;
    case 'invite_not_found':
      return WORKSPACE_MESSAGES.inviteInvalid;
    case 'invite_used':
      return WORKSPACE_MESSAGES.inviteUsed;
    case 'invite_expired':
      return WORKSPACE_MESSAGES.inviteExpired;
    case 'invite_wrong_email':
      return WORKSPACE_MESSAGES.inviteWrongEmail;
    case 'workspace_unavailable':
      return WORKSPACE_MESSAGES.deletionScheduled;
    case 'prompt_not_found':
      return WORKSPACE_MESSAGES.promptNotFound;
    case 'prompt_superseded':
      return WORKSPACE_MESSAGES.promptSuperseded;
    default:
      return WORKSPACE_MESSAGES.unavailable;
  }
}
