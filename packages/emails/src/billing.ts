import { escapeHtml, oneLine, type EmailContent } from './html';

/**
 * An email about a plan, to the Owner alone (step 15 sections 4.5 to 4.8; F8-11 to F8-14, SP-33). What it
 * says is written by `packages/billing`, which knows what is due; this is its form.
 */
export interface BillingEmailInput {
  /** The product's name: this email is ours. */
  readonly product: string;
  readonly workspaceName: string;
  readonly subject: string;
  readonly paragraphs: readonly string[];
  readonly button: { readonly label: string; readonly url: string };
  /** Our billing page, when the button leads to the payment provider's. */
  readonly billingUrl: string | null;
}

export function billingEmail(input: BillingEmailInput): EmailContent {
  const product = oneLine(input.product);
  const subject = oneLine(input.subject);
  const paragraphs = input.paragraphs.map(oneLine);
  const { label, url } = input.button;
  const about = 'Your plan and your invoices are on the billing page';
  const why = `You get this email because you own the workspace ${oneLine(input.workspaceName)}.`;

  const text = [
    ...paragraphs,
    `${label}: ${url}`,
    ...(input.billingUrl ? [`${about}: ${input.billingUrl}`] : []),
    why,
    `— ${product}`,
  ].join('\n\n');

  const paragraph = (content: string, extra = '') =>
    `<p style="margin:0 0 16px;font:15px/1.5 Arial,Helvetica,sans-serif;color:#0b0b10${extra}">${content}</p>`;
  const small = ';margin:16px 0 0;font-size:12.5px;color:#5a616e';
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#f3f4f6">',
    '<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e5e9;border-radius:14px;padding:28px">',
    paragraph(`<b>${escapeHtml(product)}</b>`, ';font-size:17px'),
    ...paragraphs.map((each) => paragraph(escapeHtml(each))),
    `<p style="margin:0"><a href="${escapeHtml(url)}" style="display:inline-block;background:#0b0b10;color:#ffffff;text-decoration:none;font:600 15px Arial,Helvetica,sans-serif;padding:12px 18px;border-radius:10px">${escapeHtml(label)}</a></p>`,
    ...(input.billingUrl
      ? [paragraph(`<a href="${escapeHtml(input.billingUrl)}" style="color:#5a616e">${about}</a>.`, small)]
      : []),
    paragraph(escapeHtml(why), small),
    '</div></body></html>',
  ].join('');

  return { subject, html, text };
}
