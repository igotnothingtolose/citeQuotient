/**
 * The documents people agree to when they sign up (SP-33, step 03 section 4.6), by version. A
 * version is the date its text took effect. A new text gets a new version here: people are asked
 * to agree again on their next visit, and `consents` keeps every version each person agreed to.
 * The texts are placeholders until the founders' legal documents arrive (brief B8, decision S03-15).
 */
export const LEGAL_VERSIONS = {
  terms: '2026-12-14',
  privacy: '2026-12-14',
} as const;

export type LegalDocument = keyof typeof LEGAL_VERSIONS;

export const LEGAL_DOCUMENTS = Object.keys(LEGAL_VERSIONS) as LegalDocument[];
