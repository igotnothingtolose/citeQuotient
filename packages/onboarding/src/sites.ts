import { parse } from 'tldts';

/**
 * A website as a person types it (step 07 section 4.2; F8-02, F8-03, F8-17): "https://www.RivalCo.com/crm/"
 * is the host `rivalco.com` and, for a rival, the product page `/crm`. Links to Instagram,
 * Facebook, LinkedIn, X and YouTube are profiles, not websites, and are refused with a message.
 * The web app reads input with these functions for instant feedback; the worker reads it again
 * before it checks anything, so nothing typed in a browser is trusted.
 */

/** Lower-case host names with at least one dot, as the database checks them (`HOST_NAME`). */
const HOST_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** The longest input read, and the longest product path kept. */
export const MAX_SITE_INPUT = 500;
export const MAX_PRODUCT_PATH = 200;

/** Profile sites people paste instead of a website (F8-03), with their short-link domains. */
export const SOCIAL_NETWORKS = {
  instagram: { name: 'Instagram', domains: ['instagram.com', 'instagr.am'] },
  facebook: { name: 'Facebook', domains: ['facebook.com', 'fb.com', 'fb.me', 'fb.watch'] },
  linkedin: { name: 'LinkedIn', domains: ['linkedin.com', 'lnkd.in'] },
  x: { name: 'X', domains: ['x.com', 'twitter.com', 't.co'] },
  youtube: { name: 'YouTube', domains: ['youtube.com', 'youtu.be'] },
} as const satisfies Record<string, { readonly name: string; readonly domains: readonly string[] }>;

export type SocialNetwork = keyof typeof SOCIAL_NETWORKS;

export type SiteInputProblem =
  'empty' | 'too_long' | 'not_a_domain' | 'ip_address' | 'email_address' | 'social_profile';

export type SiteInput =
  | {
      readonly ok: true;
      /** Lower case, without `www.`; an internationalised name in its `xn--` form. */
      readonly host: string;
      /** The registered domain (`corvana.co.in` for `shop.corvana.co.in`). */
      readonly site: string;
      /** A path after the host (`/crm`), without a trailing slash, query or fragment; null for none. */
      readonly path: string | null;
    }
  | {
      readonly ok: false;
      readonly problem: SiteInputProblem;
      /** The profile site, for `social_profile`. */
      readonly network: SocialNetwork | null;
    };

const refuse = (problem: SiteInputProblem, network: SocialNetwork | null = null): SiteInput => ({
  ok: false,
  problem,
  network,
});

/** The registered domain of a host, or the host itself when the suffix is unknown. */
export function registeredDomain(host: string): string {
  return parse(host, { allowPrivateDomains: true }).domain ?? host;
}

/** The profile site a host belongs to, or null. */
export function socialNetwork(host: string): SocialNetwork | null {
  const bare = host.toLowerCase().replace(/\.$/, '');
  const site = registeredDomain(bare);
  for (const [network, { domains }] of Object.entries(SOCIAL_NETWORKS) as [
    SocialNetwork,
    (typeof SOCIAL_NETWORKS)[SocialNetwork],
  ][]) {
    if ((domains as readonly string[]).some((domain) => site === domain || bare === domain)) return network;
  }
  return null;
}

export function parseSiteInput(raw: string): SiteInput {
  const input = raw.trim();
  if (input === '') return refuse('empty');
  if (input.length > MAX_SITE_INPUT) return refuse('too_long');
  if (/\s/.test(input)) return refuse('not_a_domain');
  if (/^[^@/:]+@[^@/:]+$/.test(input)) return refuse('email_address');

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input)
    ? input
    : input.startsWith('//')
      ? `https:${input}`
      : `https://${input}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return refuse('not_a_domain');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return refuse('not_a_domain');
  if (url.username !== '' || url.password !== '') return refuse('not_a_domain');

  const hostname = url.hostname.replace(/\.$/, '');
  if (hostname.startsWith('[') || IPV4.test(hostname)) return refuse('ip_address');
  const host = hostname.replace(/^www\./, '');
  const network = socialNetwork(host);
  if (network) return refuse('social_profile', network);
  if (!HOST_NAME.test(host)) return refuse('not_a_domain');

  const path = productPath(url.pathname);
  if (path !== null && path.length > MAX_PRODUCT_PATH) return refuse('too_long');
  return { ok: true, host, site: registeredDomain(host), path };
}

/** `/crm/` and `//crm` are `/crm`; the root is no path at all. */
function productPath(pathname: string): string | null {
  const path = pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  return path === '' ? null : path;
}

/**
 * Misspelt endings people type (F8-03): suggested only as "Did you mean …?", never applied, and
 * only for a host that does not resolve. Longer endings come first.
 */
const SUFFIX_TYPOS: ReadonlyArray<readonly [typo: string, fix: string]> = [
  ['co.inn', 'co.in'],
  ['co.ni', 'co.in'],
  ['cp.in', 'co.in'],
  ['co.on', 'co.in'],
  ['co.ukk', 'co.uk'],
  ['co.um', 'co.uk'],
  ['co.ik', 'co.uk'],
  ['cp.uk', 'co.uk'],
  ['comm', 'com'],
  ['coom', 'com'],
  ['con', 'com'],
  ['cmo', 'com'],
  ['ocm', 'com'],
  ['cpm', 'com'],
  ['vom', 'com'],
  ['xom', 'com'],
  ['orgg', 'org'],
  ['ogr', 'org'],
  ['rog', 'org'],
  ['nett', 'net'],
  ['nte', 'net'],
  ['ner', 'net'],
  ['inn', 'in'],
];

/** "rivalco.con" → "rivalco.com"; null when nothing looks misspelt. */
export function typoSuggestion(host: string): string | null {
  for (const [typo, fix] of SUFFIX_TYPOS) {
    const ending = `.${typo}`;
    if (host.endsWith(ending) && host.length > ending.length) return `${host.slice(0, -typo.length)}${fix}`;
  }
  if (/^w{2}\.|^w{4,}\./.test(host)) {
    const rest = host.replace(/^w+\./, '');
    if (HOST_NAME.test(rest)) return rest;
  }
  return null;
}
