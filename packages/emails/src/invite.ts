import { escapeHtml, oneLine, type EmailContent } from './html';

/** An invitation to join a workspace (SP-06; step 03 section 4.5). */
export interface InviteEmailInput {
  /** The product's name, as the app shows it. */
  readonly product: string;
  readonly workspaceName: string;
  /** The name of the person who sent it, or their address when they gave no name. */
  readonly inviterName: string;
  readonly role: 'admin' | 'member';
  /** The single-use link; it carries the token, so it appears in this email and nowhere else. */
  readonly acceptUrl: string;
  readonly expiresAt: Date;
}

const ROLE_WORDS = {
  admin: {
    article: 'an Admin',
    does: 'Admins can do everything except billing: projects, prompts, reports and the team.',
  },
  member: {
    article: 'a Member',
    does: 'Members work in projects: prompts, answers, fixes and reports.',
  },
} as const;

const EXPIRY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});

export function inviteEmail(input: InviteEmailInput): EmailContent {
  const workspace = oneLine(input.workspaceName);
  const inviter = oneLine(input.inviterName);
  const product = oneLine(input.product);
  const role = ROLE_WORDS[input.role];
  const expires = `${EXPIRY.format(input.expiresAt)} UTC`;

  const subject = `${inviter} invited you to ${workspace} on ${product}`;
  const intro = `${inviter} invited you to join ${workspace} on ${product} as ${role.article}.`;
  const once = `The link works once and expires on ${expires}. To accept, sign in or create an account with this email address.`;
  const ignore = 'If you were not expecting this invite, you can ignore this email.';
  const about = `${product} shows agencies and brands how AI answer engines talk about them.`;

  const text = [intro, role.does, `Accept the invite: ${input.acceptUrl}`, once, ignore, `— ${about}`].join(
    '\n\n',
  );

  const paragraph = (content: string, extra = '') =>
    `<p style="margin:0 0 16px;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0b0b10${extra}">${content}</p>`;
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f4f7f5">',
    '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e5e9;border-radius:14px;padding:28px">',
    paragraph(`<b>${escapeHtml(product)}</b>`, ';font-size:17px'),
    paragraph(
      `${escapeHtml(inviter)} invited you to join <b>${escapeHtml(workspace)}</b> as ${escapeHtml(role.article)}.`,
    ),
    paragraph(escapeHtml(role.does), ';color:#373c47'),
    `<p style="margin:0 0 20px"><a href="${escapeHtml(input.acceptUrl)}" style="display:inline-block;background:#0b0b10;color:#ffffff;text-decoration:none;font:600 15px Arial,Helvetica,sans-serif;padding:12px 18px;border-radius:10px">Accept the invite</a></p>`,
    paragraph(escapeHtml(once), ';font-size:13px;color:#5a616e'),
    paragraph(escapeHtml(ignore), ';font-size:13px;color:#5a616e'),
    paragraph(escapeHtml(about), ';margin:0;font-size:12.5px;color:#6b7280'),
    '</div></body></html>',
  ].join('');

  return { subject, html, text };
}
