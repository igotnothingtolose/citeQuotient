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
  // Step 08: the client's names after setup.
  projectNotFound: 'That project is not in this workspace, or it has no client brand yet.',
  aliasText: 'Enter a name of up to 120 characters on one line.',
  aliasTaken: 'That name already counts as the client.',
  aliasNotFound: 'That alias is no longer on the project. Reload to see its names.',
  aliasChanged: 'That name changed meanwhile. Reload to see the brand’s names.',
  labelDomain: 'Enter a domain such as example.com.',
  labelChoice: 'Choose how this domain counts. A rival must be one of this project’s rivals.',
  labelChanged: 'That label changed meanwhile. Reload to see the project’s labels.',
  // Step 07: plans, limits and the free-plan controls.
  emailNotVerified: 'Confirm your email address first: open the link we sent you, then try again.',
  emailInvalid: 'Your account’s email address cannot start a free plan. Write to us and we will sort it out.',
  freeWorkspaceTaken:
    'Your email domain already has a free workspace. Ask its Owner to invite you, or choose a paid plan.',
  noPlan: 'Choose a plan for this workspace first.',
  planEnded: 'This workspace’s trial has ended. Choose a plan to add more; nothing has been deleted.',
  planAlreadyChosen: 'This workspace already has a plan.',
  planUnavailable: 'That plan is not available for this workspace.',
  paymentRequired:
    'Paid plans start with payment, which is not open yet. Start the 14-day trial; your data stays when you choose a plan.',
  limitProjects:
    'You’ve reached your plan’s projects. Upgrade to add more; tracking for your current projects keeps running either way.',
  limitPrompts:
    'You’ve reached your plan’s prompts. Upgrade to add more; tracking for your current prompts keeps running either way.',
  limitDailyPrompts:
    'You’ve reached your plan’s daily prompts. Upgrade for more, or keep this prompt weekly.',
  limitAudits: 'You’ve used your plan’s audits for now. Upgrade for more.',
  freeAuditRateAccount: 'You’ve started as many free audits as we allow in a day. Try again tomorrow.',
  setupRate: 'You’ve run as many site checks as we allow in an hour. Try again in a few minutes.',
  setupSite: 'Enter a domain, such as brand.com.',
  setupUnchecked: 'A domain or rival in this setup has not passed its check. Check it again, or remove it.',
  setupInvalid: 'Something in this setup is missing or too long. Go back through the steps and try again.',
  brandHasProject: 'A brand workspace tracks one brand, and this one is set up already.',
  freeAuditRateDomain: 'That domain has had as many free audits as we allow in a day. Try again tomorrow.',
  auditDomain: 'Enter the domain to audit.',
  // Step 10: instant audits.
  auditInvalid: 'Something in this audit is missing or too long. Check its details and try again.',
  auditQuestions: 'Run 15 to 25 different questions, at least one of them without the brand’s name.',
  auditDrafts: 'Ten audits are waiting for their questions. Run or delete one of them first.',
  auditsPaused:
    'New audits are paused while we fix a problem on our side. Nothing has counted against your plan; try again later.',
  auditState: 'This audit has moved on since you opened it. Reload to see where it is.',
  auditNotFound: 'That audit is not in this workspace, or it has been deleted.',
  auditNotYours: 'Only the Owner, an Admin or the person who ran this audit can delete it.',
  auditRunning: 'This audit is still running. Delete it once it has finished.',
  workspaceClosing: 'This workspace is scheduled for deletion, so it runs no new audits.',
  screenshotNotOffered: 'Screenshots are taken of Google AI Overview and AI Mode answers only.',
  screenshotWindow:
    'DataForSEO keeps a results page for 7 days after the check, so this one can no longer be taken.',
  screenshotCap: 'This workspace has taken all its screenshots for this month.',
  screenshotRequested: 'A screenshot of this answer is already taken or on its way.',
  // Step 11: a project's rivals.
  rivalLimit: 'Projects track up to 5 rivals. Remove one in Project setup to add another.',
  rivalName: 'Enter the rival’s name, up to 120 characters.',
  brandNameTaken: 'This project already tracks a brand by that name.',
  rivalSiteOwn: 'That is this project’s own domain, not a rival’s.',
  rivalSiteTaken: 'Another rival in this project already has that domain.',
  rivalNotFound: 'That rival is no longer in this project. Reload to see its rivals.',
  // Step 11: the new-brand queue.
  mergeBrand: 'Choose the brand this name belongs to.',
  mergeProduct: 'A product cannot have products of its own. Choose the brand it belongs to.',
  ignoreReason: 'Choose why this name should be ignored.',
  ignoredAlready: 'That name is on this project’s ignore list already.',
  ignoredNotFound: 'That name is no longer on this project’s ignore list.',
  // Step 12: source gaps and the fix list.
  projectClosed:
    'This project is archived, or its workspace is scheduled for deletion, so nothing in it can change.',
  sourceRate: 'You’ve asked for as many checks or briefs as we allow in an hour. Try again in a while.',
  fixType: 'Choose what kind of fix this is.',
  fixTitle: 'Give the fix a title of up to 200 characters.',
  fixPage: 'Enter the page’s full address, such as https://brand.com/pricing.',
  fixOwner: 'Choose an owner: a role in a few words, or someone on the team.',
  fixNotes: 'Notes take up to 4,000 characters.',
  fixDue: 'Enter the due date as a day, or leave it empty.',
  fixEngines: 'Choose at least one engine for the target questions.',
  fixGone: 'That fix is no longer in this project’s list. Reload to see the latest.',
  fixExists: 'The fix list already has a fix for that page.',
  fixTargets: 'A target question changed since you opened this. Reload, then choose the questions again.',
  fixTargetsSettled:
    'The target questions are settled once a fix is done, so the result is measured on the questions it set out to move.',
  fixStatus: 'Choose To do, In progress, Done or Won.',
  fixNote: 'The note takes up to 1,000 characters.',
  fixNoteNeeded: '“Won” needs before-and-after evidence. Without it, add a note that says why.',
  pageNotChecked:
    'That page is not checked: it is the client’s own, or somebody has marked that it names them.',
  pageGone: 'That page is no longer among this project’s sources. Reload to see the latest list.',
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
    case 'not_member':
      return WORKSPACE_MESSAGES.notYours;
    case 'email_not_verified':
      return WORKSPACE_MESSAGES.emailNotVerified;
    case 'email_invalid':
      return WORKSPACE_MESSAGES.emailInvalid;
    case 'free_workspace_taken':
      return WORKSPACE_MESSAGES.freeWorkspaceTaken;
    case 'no_plan':
      return WORKSPACE_MESSAGES.noPlan;
    case 'plan_ended':
      return WORKSPACE_MESSAGES.planEnded;
    case 'plan_already_chosen':
      return WORKSPACE_MESSAGES.planAlreadyChosen;
    case 'plan_unavailable':
      return WORKSPACE_MESSAGES.planUnavailable;
    case 'payment_required':
      return WORKSPACE_MESSAGES.paymentRequired;
    case 'limit_projects':
      return WORKSPACE_MESSAGES.limitProjects;
    case 'limit_prompts':
      return WORKSPACE_MESSAGES.limitPrompts;
    case 'limit_daily_prompts':
      return WORKSPACE_MESSAGES.limitDailyPrompts;
    case 'limit_audits':
      return WORKSPACE_MESSAGES.limitAudits;
    case 'free_audit_rate_account':
      return WORKSPACE_MESSAGES.freeAuditRateAccount;
    case 'free_audit_rate_domain':
      return WORKSPACE_MESSAGES.freeAuditRateDomain;
    case 'audit_domain':
      return WORKSPACE_MESSAGES.auditDomain;
    case 'audit_invalid':
      return WORKSPACE_MESSAGES.auditInvalid;
    case 'audit_questions':
      return WORKSPACE_MESSAGES.auditQuestions;
    case 'audit_drafts':
      return WORKSPACE_MESSAGES.auditDrafts;
    case 'audits_paused':
      return WORKSPACE_MESSAGES.auditsPaused;
    case 'audit_state':
      return WORKSPACE_MESSAGES.auditState;
    case 'audit_not_found':
      return WORKSPACE_MESSAGES.auditNotFound;
    case 'audit_not_yours':
      return WORKSPACE_MESSAGES.auditNotYours;
    case 'audit_running':
      return WORKSPACE_MESSAGES.auditRunning;
    case 'workspace_closing':
      return WORKSPACE_MESSAGES.workspaceClosing;
    case 'setup_rate':
      return WORKSPACE_MESSAGES.setupRate;
    case 'screenshot_not_offered':
      return WORKSPACE_MESSAGES.screenshotNotOffered;
    case 'screenshot_window':
      return WORKSPACE_MESSAGES.screenshotWindow;
    case 'screenshot_cap':
      return WORKSPACE_MESSAGES.screenshotCap;
    case 'screenshot_requested':
      return WORKSPACE_MESSAGES.screenshotRequested;
    case 'setup_unchecked':
      return WORKSPACE_MESSAGES.setupUnchecked;
    case 'setup_invalid':
      return WORKSPACE_MESSAGES.setupInvalid;
    case 'brand_workspace_has_project':
      return WORKSPACE_MESSAGES.brandHasProject;
    case 'rival_limit':
      return WORKSPACE_MESSAGES.rivalLimit;
    case 'brand_name':
      return WORKSPACE_MESSAGES.rivalName;
    case 'brand_name_taken':
      return WORKSPACE_MESSAGES.brandNameTaken;
    case 'rival_site_own':
      return WORKSPACE_MESSAGES.rivalSiteOwn;
    case 'rival_site_taken':
      return WORKSPACE_MESSAGES.rivalSiteTaken;
    case 'project_closed':
      return WORKSPACE_MESSAGES.projectClosed;
    case 'source_rate':
      return WORKSPACE_MESSAGES.sourceRate;
    case 'fix_type':
      return WORKSPACE_MESSAGES.fixType;
    case 'fix_title':
      return WORKSPACE_MESSAGES.fixTitle;
    case 'fix_page':
      return WORKSPACE_MESSAGES.fixPage;
    case 'fix_owner':
      return WORKSPACE_MESSAGES.fixOwner;
    case 'fix_notes':
      return WORKSPACE_MESSAGES.fixNotes;
    case 'fix_exists':
      return WORKSPACE_MESSAGES.fixExists;
    case 'fix_targets':
      return WORKSPACE_MESSAGES.fixTargets;
    case 'fix_targets_settled':
      return WORKSPACE_MESSAGES.fixTargetsSettled;
    case 'fix_status':
      return WORKSPACE_MESSAGES.fixStatus;
    case 'fix_note':
      return WORKSPACE_MESSAGES.fixNote;
    case 'note_needed':
      return WORKSPACE_MESSAGES.fixNoteNeeded;
    case 'page_class':
      return WORKSPACE_MESSAGES.pageNotChecked;
    default:
      return WORKSPACE_MESSAGES.unavailable;
  }
}
