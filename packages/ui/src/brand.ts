/**
 * Product identity (decision FD-01): the app's screens, its emails and the reports that carry our own
 * branding read the name from here. The worker imports this file alone (`@cq/ui/brand`).
 */
export const PRODUCT = {
  name: 'CiteQuotient',
} as const;

/** The prototype's accent green, used by the logo and focus rings. */
export const ACCENT = '#00a862';
