/**
 * What a cited source is to a project (F3-06): the client's own site or profile, a rival's, a
 * community site (Reddit, Quora, YouTube, forums) or a third party. Business profiles carry the
 * class of the brand they belong to; their kind (`business_profile`) says they are profiles.
 */
export const CITATION_CLASSES = ['own', 'rival', 'community', 'third_party'] as const;
export type CitationClass = (typeof CITATION_CLASSES)[number];

/** The optional kinds of third-party source (F3-06). */
export const SOURCE_SUBTYPES = ['review_site', 'news', 'directory', 'marketplace'] as const;
export type SourceSubtype = (typeof SOURCE_SUBTYPES)[number];
