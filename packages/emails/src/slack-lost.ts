import { escapeHtml, listWords, oneLine, type EmailContent } from './html';

/** Tells an agency that its Slack no longer takes our alerts (F7-06; step 14 sections 4.4 and 4.7). */
export interface SlackLostEmailInput {
  /** The product's name: this email is ours, to the people who run the workspace. */
  readonly product: string;
  readonly workspaceName: string;
  /** The Slack workspace, by its own name. */
  readonly slackName: string;
  /** What happened there, as a sentence says it: "our app was removed from your Slack". */
  readonly reason: string;
  /** The projects whose alerts went to a channel there. */
  readonly projects: readonly string[];
  /** Where Slack is connected again. */
  readonly url: string;
}

/** An email names this many projects; the page has them all. */
const NAMED_PROJECTS = 6;

export function slackLostEmail(input: SlackLostEmailInput): EmailContent {
  const product = oneLine(input.product);
  const slack = oneLine(input.slackName);
  const reason = oneLine(input.reason);
  const names = input.projects.map(oneLine);
  const listed =
    names.length > NAMED_PROJECTS
      ? [...names.slice(0, NAMED_PROJECTS - 1), `${names.length - NAMED_PROJECTS + 1} more`]
      : names;

  const subject =
    listed.length > 0 ? 'Slack is disconnected: your alerts now go by email' : 'Slack is disconnected';
  const what = `We can no longer post alerts of ${oneLine(input.workspaceName)} in Slack (${slack}): ${reason}.`;
  const now =
    listed.length > 0
      ? `The alerts for ${listWords(listed)} now go by email, to the people on each list. Where nobody is on it, the Owner and the Admins get them.`
      : 'No alerts were going there, so nothing changes for now.';
  const next = 'To get alerts in Slack again, connect it on the Alerts page.';
  const open = 'Open the Alerts page';

  const text = [what, now, next, `${open}: ${input.url}`, `— ${product}`].join('\n\n');

  const paragraph = (content: string, extra = '') =>
    `<p style="margin:0 0 16px;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0b0b10${extra}">${content}</p>`;
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f3f4f6">',
    '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e5e9;border-radius:14px;padding:28px">',
    paragraph(`<b>${escapeHtml(product)}</b>`, ';font-size:17px'),
    paragraph(escapeHtml(what)),
    paragraph(escapeHtml(now)),
    paragraph(escapeHtml(next)),
    `<p style="margin:0"><a href="${escapeHtml(input.url)}" style="display:inline-block;background:#0b0b10;color:#ffffff;text-decoration:none;font:600 15px Arial,Helvetica,sans-serif;padding:12px 18px;border-radius:10px">${open}</a></p>`,
    '</div></body></html>',
  ].join('');

  return { subject, html, text };
}
