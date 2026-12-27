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
  // A trial that is over, a plan that was cancelled, or one paused over a payment: the banner says which.
  planEnded:
    'This workspace’s plan has ended or is paused, so nothing new can be added. Usage and billing shows how to go on; nothing has been deleted.',
  planIsPaid: 'This plan is paid for, so it changes on Usage and billing.',
  planAlreadyChosen: 'This workspace already has a plan.',
  planUnavailable: 'That plan is not available for this workspace.',
  paymentRequired:
    'Paid plans start with payment. Pick the plan again to go to it, or start the 14-day trial; your data stays when you choose a plan.',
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
  // Step 13: client reports and the client's live view.
  reportSchedule: 'Choose one of the days this report can go out on.',
  reportPeriod: 'Choose a month or a week that has begun, up to a year back.',
  reportRate: 'You’ve asked for 30 reports in the last hour, as many as we allow. Try again in a while.',
  reportNotReady: 'That report is not ready for this yet. Reload to see where it is.',
  reportSent: 'That report has gone out, so it can no longer be discarded.',
  reportPlace: 'Choose the report or one of its numbers to comment on.',
  reportComment: 'A comment takes up to 400 characters.',
  reportResendRate:
    'This report has been sent again 5 times today, as often as we allow. Try again tomorrow.',
  noReports: 'Client reports come with a paid plan or a trial.',
  projectPaused:
    'This project is paused, so it gets no new reports. Resume one of its prompts to start it again; the reports already made stay in the archive.',
  noRecipients: 'Nobody on this project’s list gets reports right now. Add a recipient first.',
  recipientEmail: 'Enter an email address, such as name@brand.com.',
  recipientName: 'Enter the recipient’s name, up to 80 characters.',
  recipientNote: 'The note takes up to 120 characters.',
  recipientExists: 'That address already gets this project’s reports.',
  recipientsFull: 'A project’s reports go to up to 20 people. Remove one to add another.',
  recipientGone: 'That recipient is no longer on the list. Reload to see who is.',
  recipientPaused:
    'Only an address that bounced can be tried again. Someone who unsubscribed can start again themselves, with the link in any report’s email.',
  timeZone: 'Choose a time zone from the list.',
  viewSections: 'Choose at least one section for the client to see.',
  viewPasscode: 'Enter a passcode of 4 to 64 characters.',
  viewRevoked: 'The link has changed meanwhile. Reload to see the one that works now.',
  // Step 14: alerts, and the Slack they can go to.
  alertRule: 'Choose one of the three alert rules.',
  quietHours: 'Quiet hours start between 18:00 and 23:00, or are off.',
  alertRecipient: 'Alerts go to people in this workspace. Reload to see who is in it.',
  alertRecipientsFull: 'A project’s alerts go to up to 50 people. Take one off to add another.',
  slackChannel: 'Choose one of the channels in the list.',
  slackNotConnected: 'Slack is not connected to this workspace. Connect it, then choose a channel.',
  slackNotSetUp: 'Slack is not set up here yet, so alerts go by email.',
  factField: 'Choose what kind of fact this is.',
  factText: 'Enter the fact, in up to 500 characters.',
  factTaken: 'The facts sheet already says that.',
  factsFull: 'A facts sheet holds up to 50 facts. Remove one to add another.',
  factGone: 'That fact is no longer in this project’s facts sheet. Reload to see the latest.',
  // Step 15: billing.
  paymentsClosed: 'Payment is not open yet. Your plan and your data stay as they are.',
  billingState: 'Choose the state your business is in: it decides the tax.',
  billingDetails:
    'Check the billing details. The legal name and the address are needed, and a GSTIN has 15 characters and starts with the code of the state you chose.',
  billingDetailsMissing: 'Add your billing details first: the invoice is made out to them.',
  planByDeal: 'We set this plan up with you, so it changes with us, not on this page.',
  subscriptionNotActive: 'No paid plan is running here now. Reload to see where this workspace stands.',
  subscriptionEnding: 'This plan was cancelled. Keep it first, then change it.',
  paymentOverdue:
    'The last renewal is not paid for yet. Once it is, the plan and the payment method can change.',
  renewalPaid: 'The next period is paid for already. The plan can change once it has begun.',
  nothingDue: 'Nothing is due yet.',
  checkoutRate: 'You’ve opened as many payment pages as we allow in an hour. Try again in a while.',
  exportRate: 'The copy was made a few minutes ago. Download that one, or make a new one a little later.',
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
    case 'plan_is_paid':
      return WORKSPACE_MESSAGES.planIsPaid;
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
    case 'report_schedule':
      return WORKSPACE_MESSAGES.reportSchedule;
    case 'report_period':
      return WORKSPACE_MESSAGES.reportPeriod;
    case 'report_rate':
      return WORKSPACE_MESSAGES.reportRate;
    case 'report_not_ready':
      return WORKSPACE_MESSAGES.reportNotReady;
    case 'report_sent':
      return WORKSPACE_MESSAGES.reportSent;
    case 'report_place':
      return WORKSPACE_MESSAGES.reportPlace;
    case 'report_comment':
      return WORKSPACE_MESSAGES.reportComment;
    case 'report_resend_rate':
      return WORKSPACE_MESSAGES.reportResendRate;
    case 'no_reports':
      return WORKSPACE_MESSAGES.noReports;
    case 'project_paused':
      return WORKSPACE_MESSAGES.projectPaused;
    case 'no_recipients':
      return WORKSPACE_MESSAGES.noRecipients;
    case 'recipient_email':
      return WORKSPACE_MESSAGES.recipientEmail;
    case 'recipient_name':
      return WORKSPACE_MESSAGES.recipientName;
    case 'recipient_note':
      return WORKSPACE_MESSAGES.recipientNote;
    case 'recipient_exists':
      return WORKSPACE_MESSAGES.recipientExists;
    case 'recipients_full':
      return WORKSPACE_MESSAGES.recipientsFull;
    case 'recipient_gone':
      return WORKSPACE_MESSAGES.recipientGone;
    case 'recipient_paused':
      return WORKSPACE_MESSAGES.recipientPaused;
    case 'time_zone':
      return WORKSPACE_MESSAGES.timeZone;
    case 'view_sections':
      return WORKSPACE_MESSAGES.viewSections;
    case 'view_passcode':
      return WORKSPACE_MESSAGES.viewPasscode;
    case 'view_revoked':
      return WORKSPACE_MESSAGES.viewRevoked;
    case 'alert_rule':
      return WORKSPACE_MESSAGES.alertRule;
    case 'quiet_hours':
      return WORKSPACE_MESSAGES.quietHours;
    case 'alert_recipient':
      return WORKSPACE_MESSAGES.alertRecipient;
    case 'alert_recipients_full':
      return WORKSPACE_MESSAGES.alertRecipientsFull;
    case 'slack_channel':
      return WORKSPACE_MESSAGES.slackChannel;
    case 'slack_not_connected':
      return WORKSPACE_MESSAGES.slackNotConnected;
    case 'payments_closed':
      return WORKSPACE_MESSAGES.paymentsClosed;
    case 'billing_state':
      return WORKSPACE_MESSAGES.billingState;
    case 'billing_details_invalid':
      return WORKSPACE_MESSAGES.billingDetails;
    case 'billing_details_missing':
      return WORKSPACE_MESSAGES.billingDetailsMissing;
    case 'plan_by_deal':
      return WORKSPACE_MESSAGES.planByDeal;
    case 'subscription_not_active':
      return WORKSPACE_MESSAGES.subscriptionNotActive;
    case 'subscription_ending':
      return WORKSPACE_MESSAGES.subscriptionEnding;
    case 'payment_overdue':
      return WORKSPACE_MESSAGES.paymentOverdue;
    case 'renewal_paid':
      return WORKSPACE_MESSAGES.renewalPaid;
    case 'nothing_due':
      return WORKSPACE_MESSAGES.nothingDue;
    case 'checkout_rate':
      return WORKSPACE_MESSAGES.checkoutRate;
    case 'export_rate':
      return WORKSPACE_MESSAGES.exportRate;
    default:
      return WORKSPACE_MESSAGES.unavailable;
  }
}
