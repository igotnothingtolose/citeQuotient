import { escapeHtml, oneLine, type EmailContent } from './html';

/** The email that brings a client its report (F6-10; step 13 section 4.5). */
export interface ReportEmailInput {
  /** Whose report it is: the agency, or our product on a plan with our branding (F6-15). */
  readonly sender: {
    readonly name: string;
    /** `#rrggbb`, dark enough to read on white and to carry white words. */
    readonly accent: string;
    readonly footer: string | null;
  };
  /** The client, as its project is called. */
  readonly client: string;
  readonly recipient: string | null;
  readonly subject: string;
  /** "your November report is ready". */
  readonly ready: string;
  /** What it says in one sentence. */
  readonly sentence: string;
  /** What its numbers were counted over: no number leaves without it (DR-02). */
  readonly basis: string;
  /** Opens the report without a sign-in; it carries the report's token. */
  readonly reportUrl: string;
  readonly unsubscribeUrl: string;
  readonly pdfAttached: boolean;
}

/**
 * Written for the client and in the sender's name alone: on an agency plan nothing in it is ours. No
 * image, so nothing in it waits for a click on "show images": the agency's name stands in its colour.
 */
export function reportEmail(input: ReportEmailInput): EmailContent {
  const sender = oneLine(input.sender.name);
  const client = oneLine(input.client);
  const subject = oneLine(input.subject);
  const name = oneLine(input.recipient ?? '');
  const intro = `${name ? `Hi ${name},` : 'Hello,'} ${oneLine(input.ready)}. ${oneLine(input.sentence)}`;
  const basis = oneLine(input.basis);
  const attached = input.pdfAttached ? 'The same report is attached as a PDF.' : '';
  const why = `You get this because ${sender} sends you ${client}’s reports. This link opens them without a sign-in, so forward it only to people who may see them.`;
  const stop = 'Stop these emails';
  const footer = oneLine(input.sender.footer ?? '');

  const text = [
    intro,
    basis,
    `Open the report: ${input.reportUrl}`,
    attached,
    why,
    `${stop}: ${input.unsubscribeUrl}`,
    `— ${footer || sender}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const accent = /^#[0-9a-f]{6}$/i.test(input.sender.accent) ? input.sender.accent : '#373c47';
  const paragraph = (content: string, extra = '') =>
    `<p style="margin:0 0 16px;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0b0b10${extra}">${content}</p>`;
  const small = ';font-size:12.5px;color:#5a616e';
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f3f4f6">',
    `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e5e9;border-top:4px solid ${accent};border-radius:10px;padding:28px">`,
    paragraph(`<b>${escapeHtml(sender)}</b>`, `;font-size:17px;color:${accent}`),
    paragraph(escapeHtml(intro)),
    paragraph(escapeHtml(basis), small),
    `<p style="margin:0 0 20px"><a href="${escapeHtml(input.reportUrl)}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font:600 15px Arial,Helvetica,sans-serif;padding:12px 18px;border-radius:8px">Open the report</a></p>`,
    ...(attached ? [paragraph(escapeHtml(attached), ';color:#373c47')] : []),
    paragraph(
      `${escapeHtml(why)} <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#5a616e">${stop}</a>.`,
      small,
    ),
    paragraph(escapeHtml(footer || sender), `;margin:0${small}`),
    '</div></body></html>',
  ].join('');

  return { subject, html, text };
}
