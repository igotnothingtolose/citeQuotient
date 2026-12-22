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

/** What a ranked list counts, in the plural: "12 CRM tools", "9 agencies compared". */
const LISTED_THINGS =
  'agencies|alternatives|apps|applications|brands|cleansers|companies|consultants|creams|crms|firms|' +
  'moisturi[sz]ers|options|picks|platforms|products|providers|serums|services|sites|software|solutions|' +
  'sunscreens|systems|tools|washes|websites';

const RANKED_LIST: readonly RegExp[] = [
  // "Best CRM for small business", "The top CRM tools", "2026 best sunscreens".
  /^(?:(?:the|our|\d{4})\s+)*(?:best|top)\b/u,
  // "10 best CRMs", "The 11 best CRMs", "20 top companies", "12 affordable, best-rated apps".
  /\b\d{1,3}\s*\+?\s+(?:[\p{L}\p{N}&'.,-]+\s+){0,3}(?:best|top)\b/u,
  // "Top 10 agencies", "Which CRM is best? Top 8".
  /\b(?:best|top)\s+\d{1,3}\b/u,
  // "25+ CRM tools", "5 Indian skincare brands you need to try", "9 agencies compared".
  new RegExp(
    `(?:^|[:|–—-]\\s+)(?:the\\s+)?\\d{1,3}\\s*\\+?\\s+(?:[\\p{L}\\p{N}&'.,-]+\\s+){0,5}(?:${LISTED_THINGS})\\b`,
    'u',
  ),
  /\b\d{1,3}\s+(?:[\p{L}\p{N}&'.,-]+\s+){0,2}compared\b/u,
  // "PipeLoop alternatives".
  /\balternatives\b/u,
  // The same in Hindi: top, best (twice), "the best".
  /टॉप|बेस्ट|सर्वश्रेष्ठ|सबसे अच्छ/u,
];

/** "Best Digital Marketing Company in Noida": one company praising itself, not a list of them. */
const ONE_COMPANY =
  /^(?:the\s+)?(?:best|top)\s+(?:[\p{L}\p{N}&'.-]+\s+){0,4}(?:agency|company|firm|studio)\b/u;

/**
 * Whether a cited page is a ranked list ("listicle"): "10 best CRMs in India", "Zoho alternatives".
 * No list of sites can say it, as any site can publish one, so the page's title decides, or the last
 * part of its address when the engine gave no title. F4 counts these apart in the sources behind a
 * rival's wins (F4-05); F3 keeps them under third-party sites.
 */
export function readsLikeListicle(title: string | null, url: string | null = null): boolean {
  const words = (title ?? '').trim() || lastPathWords(url);
  const text = words.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
  if (ONE_COMPANY.test(text) && !/\d/.test(text.replace(/\b\d{4}\b/g, ''))) return false;
  return RANKED_LIST.some((pattern) => pattern.test(text));
}

/** "https://example.com/blog/best-crm-india" → "best crm india". */
function lastPathWords(url: string | null): string {
  if (!url) return '';
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
    return decodeURIComponent(last)
      .replace(/\.[a-z]{2,5}$/i, '')
      .replace(/[-_+]+/g, ' ')
      .trim();
  } catch {
    return '';
  }
}
