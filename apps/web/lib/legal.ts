import { LEGAL_VERSIONS } from '@cq/config/legal';

/**
 * What the account data is used for, shown on the sign-up form and the consent page (SP-33, step 03
 * section 4.6), and the public policy pages (section 4.7). The texts are placeholders until the
 * founders' legal documents arrive (brief B8); the versions live in @cq/config, where the sign-up
 * form and the database read them too (decision S03-15).
 */

export const PURPOSE_TITLE = 'What we use your details for';

export const PURPOSE =
  'Your name and email address create and secure your account. We use them to send your sign-in ' +
  'links, invites and service emails, and to show your teammates who changed what in your workspace. ' +
  'We do not sell them or use them for advertising, and a workspace Owner can ask us to delete the ' +
  'workspace at any time.';

export interface PolicySection {
  readonly heading: string;
  readonly body: string;
}

export interface PolicyPage {
  readonly title: string;
  /** Set for the documents people agree to at sign-up. */
  readonly version?: string;
  readonly summary: string;
  readonly sections: readonly PolicySection[];
}

export const PLACEHOLDER_NOTICE =
  'This page is a placeholder. The final text comes from our legal documents, which are being prepared.';

export const POLICY_PAGES = {
  terms: {
    title: 'Terms of service',
    version: LEGAL_VERSIONS.terms,
    summary: 'The agreement between you and us when you use the service.',
    sections: [
      {
        heading: 'The service',
        body: 'We measure how AI answer engines mention brands, and show the answers behind every number.',
      },
      {
        heading: 'Your account and workspace',
        body: 'You keep your sign-in details safe. A workspace Owner manages its plan, its people and its deletion.',
      },
      {
        heading: 'Acceptable use',
        body: 'Use the service for brands you represent, and do not try to reach other workspaces’ data.',
      },
    ],
  },
  privacy: {
    title: 'Privacy policy',
    version: LEGAL_VERSIONS.privacy,
    summary: 'What personal data we hold, why, and the choices you have.',
    sections: [
      { heading: 'What we use your details for', body: PURPOSE },
      {
        heading: 'Where your data lives',
        body: 'Each workspace’s data is kept apart from every other workspace’s, enforced in the database.',
      },
      {
        heading: 'Deletion',
        body: 'A workspace Owner can ask for the workspace to be deleted. It is deleted after a notice period, during which the Owner can change their mind.',
      },
    ],
  },
  refunds: {
    title: 'Refunds and cancellation',
    summary: 'How cancelling a plan works and when we refund.',
    sections: [
      {
        heading: 'Cancelling',
        body: 'A workspace Owner can cancel at any time; the plan runs to the end of the period already paid.',
      },
      { heading: 'Refunds', body: 'Our refund terms will be set out here before paid plans open.' },
    ],
  },
  contact: {
    title: 'Contact us',
    summary: 'How to reach the people behind the service.',
    sections: [
      {
        heading: 'Email and address',
        body: 'Our support email address, business address and phone number will be listed here.',
      },
    ],
  },
  pricing: {
    title: 'Pricing',
    summary: 'Plans for agencies and for brands.',
    sections: [{ heading: 'Plans', body: 'Plans and prices will be listed here soon.' }],
  },
} as const satisfies Record<string, PolicyPage>;

export type PolicyName = keyof typeof POLICY_PAGES;
