import {
  reportBranding,
  safeLink,
  type ReportBranding,
  type WorkspaceBranding,
} from '@cq/audit/branding-rules';

/*
 * Whose report it is (F6-01, F6-15): on an agency plan everything carries the agency's name, mark,
 * colour and words, and nothing carries ours: not the pages, the PDF, the emails or the live view. It is
 * frozen with the report, so a report that has gone out keeps the look it went out with (S13-14).
 * The branding page previews it in the browser, so nothing here brings the rest of a report along.
 */
export interface ClientReportBranding extends ReportBranding {
  /** The name its emails come from. */
  readonly sender: string;
  /** Where an answer to them goes. */
  readonly replyTo: string | null;
}

/** What the workspace has set for its reports; everything may still be empty. */
export interface ReportSender extends WorkspaceBranding {
  readonly sender_name: string | null;
  readonly reply_to: string | null;
}

export function clientReportBranding(input: {
  /** The plan shows the agency's branding and none of ours. */
  readonly whiteLabel: boolean;
  readonly workspaceName: string;
  readonly branding: ReportSender | null;
  /** The Owner's address stands in until a reply-to is set, so there is always somebody to ask. */
  readonly ownerEmail: string | null;
  readonly product: { readonly name: string; readonly url: string };
}): ClientReportBranding {
  const base = reportBranding(input);
  const replyTo = input.branding?.reply_to?.trim() || input.ownerEmail;
  if (base.owner === 'ours')
    return {
      ...base,
      // Our own plans report to the people who have the account: there is nothing to sell them here.
      cta: { title: 'Questions about this report?', text: 'Reply to its email.', label: null, url: null },
      sender: base.name,
      replyTo,
    };
  return {
    ...base,
    cta: {
      title: 'Questions about this report?',
      text: replyTo ? `${base.name} is glad to go through it with you: ${replyTo}.` : `Ask ${base.name}.`,
      label: base.cta.label,
      url: base.cta.label ? safeLink(input.branding?.cta_url ?? null) : null,
    },
    sender: input.branding?.sender_name?.trim() || base.name,
    replyTo,
  };
}

/** A stored branding, when it is one; null for anything else. */
export function readReportBranding(stored: unknown): ClientReportBranding | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const { owner, name, accent, sender, cta } = stored as Partial<ClientReportBranding>;
  return (owner === 'agency' || owner === 'ours') &&
    typeof name === 'string' &&
    typeof accent === 'string' &&
    typeof sender === 'string' &&
    typeof cta === 'object'
    ? (stored as ClientReportBranding)
    : null;
}
