/**
 * Email templates sent through Resend (SP-29). Each template is a pure function from what the
 * email says to its subject, HTML and plain text; the sender lives with the service that sends it.
 * Supabase Auth's own emails (sign-up, magic link, reset) are templates in packages/db/supabase.
 */
export { escapeHtml, oneLine, type EmailContent } from './html';
export { alertEmail, type AlertEmailInput, type AlertEmailItem } from './alert';
export { billingEmail, type BillingEmailInput } from './billing';
export { inviteEmail, type InviteEmailInput } from './invite';
export { pausedEmail, type PausedEmailInput } from './paused';
export { reportEmail, type ReportEmailInput } from './report';
export { slackLostEmail, type SlackLostEmailInput } from './slack-lost';
