import { escapeHtml, oneLine, type EmailContent } from './html';

/** One alert of an email: whom it is about, what happened, and where to look and act. */
export interface AlertEmailItem {
  readonly head: string;
  readonly text: string;
  /** "Add it as a rival?": what we ask about it. */
  readonly ask: string | null;
  /** The evidence first. */
  readonly links: readonly { readonly label: string; readonly url: string }[];
}

/** The email that tells a member of an agency what changed for its clients (F7-06; step 14 section 4.4). */
export interface AlertEmailInput {
  /** Our product: alerts go to the agency's own people, never to its clients. */
  readonly productName: string;
  readonly subject: string;
  /** "5 alerts for 2 clients: …", in a digest. */
  readonly intro: string | null;
  readonly items: readonly AlertEmailItem[];
  /** Alerts the email leaves to the inbox. */
  readonly more: number;
  /** How a drop is judged, when there is one. */
  readonly basis: string | null;
  /** Why it is an email and not a Slack message, "the channel is archived"; null when it always was one. */
  readonly insteadOfSlack: string | null;
  /** Whether the reader is on the list; else they run the workspace, and nobody is on it (section 4.4). */
  readonly listed: boolean;
  readonly inboxUrl: string;
  /** Where to choose who gets which alerts. */
  readonly settingsUrl: string;
}

const FONT = 'Arial,Helvetica,sans-serif';

export function alertEmail(input: AlertEmailInput): EmailContent {
  const subject = oneLine(input.subject);
  const product = oneLine(input.productName);
  const more = input.more > 0 ? `${input.more} more in your inbox` : null;
  const slack =
    input.insteadOfSlack === null ? null : `Sent by email because ${oneLine(input.insteadOfSlack)}.`;
  const why = input.listed
    ? 'You get this because you are on the list for these alerts.'
    : 'You get this because you run this workspace and nobody is on the list for these alerts.';
  const manage = 'Manage alerts';

  const text = [
    input.intro ? oneLine(input.intro) : '',
    ...input.items.map((item) =>
      [
        oneLine(item.head),
        `${oneLine(item.text)}${item.ask ? ` ${oneLine(item.ask)}` : ''}`,
        ...item.links.map((link) => `${link.label}: ${link.url}`),
      ].join('\n'),
    ),
    more ? `${more}: ${input.inboxUrl}` : '',
    input.basis ? oneLine(input.basis) : '',
    slack ?? '',
    `${why} ${manage}: ${input.settingsUrl}`,
    `— ${product}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const paragraph = (content: string, extra = ''): string =>
    `<p style="margin:0 0 12px;font:15px/1.5 ${FONT};color:#0b0b10${extra}">${content}</p>`;
  const small = ';font-size:12.5px;color:#5a616e';
  const anchor = (url: string, label: string, style: string): string =>
    `<a href="${escapeHtml(url)}" style="${style}">${escapeHtml(label)}</a>`;
  const button = `display:inline-block;background:#0b0b10;color:#ffffff;text-decoration:none;font:600 14px ${FONT};padding:10px 14px;border-radius:8px;margin:0 12px 6px 0`;
  const plain = `display:inline-block;color:#373c47;font:600 14px ${FONT};padding:10px 0;margin:0 12px 6px 0`;
  const item = ({ head, text: said, ask, links }: AlertEmailItem, index: number): string =>
    [
      `<div style="${index === 0 ? '' : 'border-top:1px solid #e2e5e9;'}padding:${index === 0 ? 0 : 16}px 0 4px">`,
      paragraph(`<b>${escapeHtml(oneLine(head))}</b>`, ';margin:0 0 4px'),
      paragraph(`${escapeHtml(oneLine(said))}${ask ? ` <b>${escapeHtml(oneLine(ask))}</b>` : ''}`),
      `<p style="margin:0 0 10px">${links
        .map(({ label, url }, at) => anchor(url, label, at === 0 ? button : plain))
        .join('')}</p>`,
      '</div>',
    ].join('');

  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f3f4f6">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e5e9;border-radius:10px;padding:28px">',
    ...(input.intro ? [paragraph(escapeHtml(oneLine(input.intro)), ';margin:0 0 20px')] : []),
    ...input.items.map(item),
    ...(more ? [paragraph(anchor(input.inboxUrl, more, 'color:#373c47'))] : []),
    `<div style="border-top:1px solid #e2e5e9;padding:16px 0 0">`,
    ...(input.basis ? [paragraph(escapeHtml(oneLine(input.basis)), small)] : []),
    ...(slack ? [paragraph(escapeHtml(slack), small)] : []),
    paragraph(
      `${escapeHtml(why)} ${anchor(input.settingsUrl, manage, 'color:#5a616e')}.`,
      `;margin:0${small}`,
    ),
    '</div></div></body></html>',
  ].join('');

  return { subject, html, text };
}
