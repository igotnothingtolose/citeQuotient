import { parse } from 'tldts';
import { bareHost } from './urls';

/**
 * Who a site belongs to, through the Public Suffix List (step 05 section 4.3, F3-06, F3-13): the
 * registered domain of `blog.corvana.co.in` is `corvana.co.in`, so an own domain covers its
 * subdomains, and `corvana.in` is a country site of `corvana.com`.
 */

export interface Site {
  /** The host, lower case, without `www.`. */
  readonly host: string;
  /** The registered domain (`corvana.co.in`); the host itself for an IP address or unknown suffix. */
  readonly site: string;
  /** The registered domain without its public suffix (`corvana`). */
  readonly name: string;
  /** Whether the suffix is a country's (`.in`, `.co.uk`), so the site can be a country site. */
  readonly country: boolean;
}

/**
 * Two-letter country domains used as generic names (`.co`, `.io`, `.ai`, `.me`, `.tv`, ...):
 * `corvana.io` is not Corvana's site for some country.
 */
// prettier-ignore
const GENERIC_COUNTRY_CODES = new Set([
  'ac', 'ag', 'ai', 'am', 'cc', 'co', 'fm', 'gd', 'gg', 'gl', 'io', 'la', 'ly', 'me', 'ms', 'nu',
  'sc', 'sh', 'so', 'tk', 'to', 'tv', 'vc', 'ws',
]);

export function siteOf(host: string): Site {
  const clean = bareHost(host);
  const parsed = parse(clean, { allowPrivateDomains: true, extractHostname: false });
  const site = parsed.domain ?? clean;
  const top = (parsed.publicSuffix ?? '').split('.').pop() ?? '';
  return {
    host: clean,
    site,
    name: parsed.domainWithoutSuffix ?? site,
    country: parsed.isIcann === true && /^[a-z]{2}$/.test(top) && !GENERIC_COUNTRY_CODES.has(top),
  };
}

/** Whether `host` is `domain` or one of its subdomains. */
export function withinDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * How a cited site belongs to a listed domain: `host` for the domain or a subdomain of it,
 * `country` for a country site of a listed registered domain (`corvana.in` for `corvana.com`), or
 * null. A country site counts only when the listed domain is itself a registered domain, so
 * listing `corvana.wixsite.com` never claims every site on the platform.
 */
export function belongsTo(cited: Site, listed: Site): 'host' | 'country' | null {
  if (withinDomain(cited.host, listed.host)) return 'host';
  if (
    listed.host === listed.site &&
    cited.country &&
    cited.site !== listed.site &&
    cited.name !== '' &&
    cited.name === listed.name
  ) {
    return 'country';
  }
  return null;
}

/**
 * Whether a URL path is under a rival's product path (`/crm`), allowing a leading locale segment
 * (`/in/crm/real-estate`, `/en-gb/crm`), as multi-product rivals arrange their country pages.
 */
export function withinPath(pathname: string, productPath: string): boolean {
  const want = productPath.toLowerCase().replace(/\/+$/, '');
  if (want === '') return true;
  const path = pathname.toLowerCase();
  const unlocalised = path.replace(/^\/[a-z]{2}(?:[-_][a-z]{2})?(?=\/)/, '');
  return [path, unlocalised].some((candidate) => candidate === want || candidate.startsWith(`${want}/`));
}
