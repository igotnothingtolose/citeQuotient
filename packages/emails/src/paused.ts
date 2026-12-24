import { escapeHtml, oneLine, type EmailContent } from './html';

/** Tells an agency that a client's address no longer gets its reports (F6-14; step 13 section 4.9). */
export interface PausedEmailInput {
  /** The product's name: this email is ours, to the people who have the account. */
  readonly product: string;
  readonly workspaceName: string;
  readonly address: string;
  readonly reason: 'bounced' | 'complained';
  /** The projects whose reports the address was getting. */
  readonly projects: readonly string[];
  /** What the receiving server said, when it said anything. */
  readonly detail: string | null;
  /** The Reports page of one of those projects. */
  readonly url: string;
}

const listed = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

export function pausedEmail(input: PausedEmailInput): EmailContent {
  const address = oneLine(input.address);
  const workspace = oneLine(input.workspaceName);
  const product = oneLine(input.product);
  const projects = listed(input.projects.map(oneLine));
  const bounced = input.reason === 'bounced';

  const subject = bounced
    ? `Reports to ${address} came back: we paused them`
    : `${address} marked a report as spam: we paused its reports`;
  const what = bounced
    ? `An email with a report for ${projects} could not be delivered to ${address}, so we paused that address in every project of ${workspace}.`
    : `Somebody at ${address} marked a report for ${projects} as spam, so we paused that address in every project of ${workspace}.`;
  const why = 'Sending on would make mail providers trust all your reports less.';
  // A complaint is theirs to make and nobody else's to undo; an address that bounced may only be full.
  const next = bounced
    ? 'Check the address with your client. Once it takes mail again, resume it on the Reports page, or add the right one there.'
    : 'We will not email it again. You can still share a report’s link with your client yourself, or add another address on the Reports page.';
  const detail = oneLine(input.detail ?? '').slice(0, 300);
  const said = detail ? `The mail server said: ${detail}` : '';

  const text = [what, why, said, next, `Open the Reports page: ${input.url}`, `— ${product}`]
    .filter(Boolean)
    .join('\n\n');

  const paragraph = (content: string, extra = '') =>
    `<p style="margin:0 0 16px;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0b0b10${extra}">${content}</p>`;
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f4f7f5">',
    '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e5e9;border-radius:14px;padding:28px">',
    paragraph(`<b>${escapeHtml(product)}</b>`, ';font-size:17px'),
    paragraph(escapeHtml(what)),
    paragraph(escapeHtml(why)),
    ...(said ? [paragraph(escapeHtml(said), ';font-size:13px;color:#5a616e')] : []),
    paragraph(escapeHtml(next)),
    `<p style="margin:0"><a href="${escapeHtml(input.url)}" style="display:inline-block;background:#0b0b10;color:#ffffff;text-decoration:none;font:600 15px Arial,Helvetica,sans-serif;padding:12px 18px;border-radius:10px">Open the Reports page</a></p>`,
    '</div></body></html>',
  ].join('');

  return { subject, html, text };
}
