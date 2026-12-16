import { registeredDomain } from './sites';

/**
 * Whether a home page is a real site (step 07 section 4.2, F8-02): not a parked page (parking
 * providers' pages, "domain for sale" text, a redirect to a domain marketplace), not a placeholder
 * (a web server's default page, "coming soon"), and not near-empty. Signatures are matched on the
 * title and the reader-mode text the page fetcher keeps; a long page is a real one whatever it
 * mentions, because parking and placeholder pages are short.
 */

export type PageContent = 'real' | 'parked' | 'placeholder' | 'empty';

export interface PageContentVerdict {
  readonly content: PageContent;
  /** What gave it away, for the message: a phrase, a title or the marketplace it redirects to. */
  readonly signal: string | null;
}

/** Domain marketplaces and parking services a parked domain redirects to or names. */
export const PARKING_SITES: readonly string[] = [
  'above.com',
  'afternic.com',
  'atom.com',
  'bodis.com',
  'brandbucket.com',
  'buydomains.com',
  'dan.com',
  'domainmarket.com',
  'domainnamesales.com',
  'efty.com',
  'hugedomains.com',
  'parkingcrew.net',
  'parklogic.com',
  'perfectdomain.com',
  'sav.com',
  'sedo.com',
  'sedoparking.com',
  'squadhelp.com',
  'undeveloped.com',
];

/** Registrars whose sale or holding pages a parked domain redirects to (`godaddy.com/forsale/...`). */
const REGISTRAR_SALE_PATHS: ReadonlyArray<readonly [site: string, path: RegExp]> = [
  ['godaddy.com', /^\/(?:forsale|domainsearch|domain-auctions)/i],
  ['namecheap.com', /^\/(?:domains\/registration|market)/i],
];

const FOR_SALE = 'domain for sale';
const PARKING = 'parking page';
const EXPIRED = 'expired domain';
const HOLDING = 'registrar’s holding page';

/** Phrases of parked pages, each with the few words the message shows. */
const PARKED_PHRASES: ReadonlyArray<readonly [phrase: string, label: string]> = [
  ['is for sale', FOR_SALE],
  ['domain for sale', FOR_SALE],
  ['buy this domain', FOR_SALE],
  ['make an offer on this domain', FOR_SALE],
  ['make an offer for this domain', FOR_SALE],
  ['inquire about this domain', FOR_SALE],
  ['get this domain', FOR_SALE],
  ['this domain name is available', FOR_SALE],
  ['is available for purchase', FOR_SALE],
  ['this web page is parked', PARKING],
  ['parked free, courtesy of', PARKING],
  ['this domain is parked', PARKING],
  ['domain parking', PARKING],
  ['parked domain', PARKING],
  ['this domain has expired', EXPIRED],
  ['domain has expired', EXPIRED],
  ['renew this domain', EXPIRED],
  ['recently registered at namecheap', HOLDING],
  ['this domain is registered at namecheap', HOLDING],
];

/** Phrases of parking pages full of advertising links, trusted only on a short page. */
const PARKING_AD_PHRASES: readonly string[] = ['related searches', 'sponsored listings', 'related links'];

const PLACEHOLDER_TITLES: readonly RegExp[] = [
  /^welcome to nginx/,
  /^apache2? .*default page/,
  /^test page for the (?:apache|nginx)/,
  /^it works!?$/,
  /^iis windows server$/,
  /^default (?:web )?(?:site )?page/,
  /^web server'?s default page/,
  /^domain default page/,
  /^index of \//,
  /^(?:website |site |page )?coming soon/,
  /^(?:website |site |page )?under construction/,
  /^launching soon/,
  /^future home of/,
  /^account suspended/,
  /^site not found/,
];

const COMING_SOON = 'coming soon';
const DEFAULT_PAGE = 'a web server’s default page';
const SUSPENDED = 'suspended account';

const PLACEHOLDER_PHRASES: ReadonlyArray<readonly [phrase: string, label: string]> = [
  ['website coming soon', COMING_SOON],
  ['website is coming soon', COMING_SOON],
  ['site is coming soon', COMING_SOON],
  ['we are launching soon', COMING_SOON],
  ['site is under construction', COMING_SOON],
  ['website is under construction', COMING_SOON],
  ['future home of something quite cool', COMING_SOON],
  ['this account has been suspended', SUSPENDED],
  ['this site is currently unavailable', SUSPENDED],
  ['default web site page', DEFAULT_PAGE],
  ['the nginx web server is successfully installed', DEFAULT_PAGE],
  ['default welcome page used to test the correct operation', DEFAULT_PAGE],
  ['congratulations! your website is', DEFAULT_PAGE],
  ['your new web server is ready to use', DEFAULT_PAGE],
];

/** Parking and placeholder pages are short: a page longer than this is real whatever it says. */
const SHORT_PAGE_CHARS = 2_000;
/** Below this much text, a page has no real content. */
export const NEAR_EMPTY_CHARS = 40;

const squash = (value: string | null): string => (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Whether a redirect ended on a marketplace or a registrar's sale page rather than the site. */
export function parkingRedirect(finalUrl: string | null, inputSite: string): string | null {
  if (!finalUrl) return null;
  let url: URL;
  try {
    url = new URL(finalUrl);
  } catch {
    return null;
  }
  const site = registeredDomain(url.hostname.replace(/^www\./, '').toLowerCase());
  if (site === inputSite) return null;
  if (PARKING_SITES.includes(site)) return site;
  for (const [registrar, path] of REGISTRAR_SALE_PATHS) {
    if (site === registrar && path.test(url.pathname)) return site;
  }
  return null;
}

/**
 * The content of a home page that was read. `inputSite` is the registered domain the person
 * typed: a marketplace checking itself (a rival that is sedo.com) is a real site.
 */
export function pageContent(
  page: { readonly title: string | null; readonly text: string | null; readonly finalUrl: string | null },
  inputSite: string,
): PageContentVerdict {
  const redirect = parkingRedirect(page.finalUrl, inputSite);
  if (redirect) return { content: 'parked', signal: `redirects to ${redirect}` };

  const title = squash(page.title);
  const text = squash(page.text);
  const marketplace = PARKING_SITES.includes(inputSite);
  const short = text.length <= SHORT_PAGE_CHARS;
  const both = `${title} ${text}`;

  if (!marketplace && short) {
    const parked = PARKED_PHRASES.find(([phrase]) => both.includes(phrase));
    if (parked) return { content: 'parked', signal: parked[1] };
    const named = PARKING_SITES.find((site) => both.includes(site));
    const ads = PARKING_AD_PHRASES.some((phrase) => both.includes(phrase));
    if (named && ads) return { content: 'parked', signal: `${PARKING}, ${named}` };
  }
  const placeholderTitle = PLACEHOLDER_TITLES.some((pattern) => pattern.test(title));
  if (placeholderTitle && short)
    return { content: 'placeholder', signal: `“${page.title?.trim() ?? title}”` };
  if (short) {
    const placeholder = PLACEHOLDER_PHRASES.find(([phrase]) => both.includes(phrase));
    if (placeholder) return { content: 'placeholder', signal: placeholder[1] };
  }
  if (text.length < NEAR_EMPTY_CHARS) return { content: 'empty', signal: null };
  return { content: 'real', signal: null };
}
