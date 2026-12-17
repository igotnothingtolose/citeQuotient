import { readFileSync } from 'node:fs';
import type { HomePageRead } from '../../src/check';

/**
 * Recorded home pages for the domain and rival checks (hand-made, see sites/README.md): what a
 * host answered over HTTPS, and how step 04's page fetcher stores it. The worker's tests serve the
 * same bodies from a local server through the real fetcher.
 */

export interface SiteFixture {
  /** The address asked for. */
  readonly url: string;
  /** Where redirects led, in order; the last is where the page was read. */
  readonly redirects: readonly string[];
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The page as the fetcher stores it (`pages` row), for the pure tests. */
  readonly read: HomePageRead;
  readonly note: string;
}

const body = (file: string): string => readFileSync(new URL(`./sites/${file}`, import.meta.url), 'utf8');
const HTML = { 'content-type': 'text/html; charset=utf-8' } as const;

/** The text the fetcher's reader keeps: tags, scripts and styles out, spaces squashed. */
export function readerText(html: string): string {
  return html
    .replace(/<(script|style|noscript|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const titleOf = (html: string): string | null => /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? null;

function page(
  url: string,
  file: string,
  note: string,
  options: { redirects?: string[]; status?: number; headers?: Record<string, string> } = {},
): SiteFixture {
  const html = body(file);
  const redirects = options.redirects ?? [];
  const finalUrl = redirects.at(-1) ?? url;
  return {
    url,
    redirects,
    status: options.status ?? 200,
    headers: { ...HTML, ...options.headers },
    body: html,
    read: {
      status: 'ok',
      reason: null,
      method: 'own',
      httpStatus: options.status ?? 200,
      finalUrl,
      title: titleOf(html),
      text: readerText(html),
    },
    note,
  };
}

export const SITE_FIXTURES = {
  'corvana.com': page(
    'https://corvana.com/',
    'live-corvana.html',
    'A live site; the bare domain redirects to www.',
    {
      redirects: ['https://www.corvana.com/'],
    },
  ),
  'corvana.in': page(
    'https://corvana.in/',
    'live-corvana-in.html',
    'A country site that redirects to the main domain’s country page.',
    { redirects: ['https://www.corvana.com/in/'] },
  ),
  'halvora.com': page('https://halvora.com/', 'parked-registrar.html', 'A registrar’s free parking page.'),
  'brindle.co.in': page('https://brindle.co.in/', 'parked-for-sale.html', 'A “domain for sale” page.'),
  'quillmark.in': page(
    'https://quillmark.in/',
    'marketplace-sale.html',
    'A parked domain that redirects to a domain marketplace.',
    { redirects: ['https://sedo.com/search/details/?domain=quillmark.in'] },
  ),
  'halvora.in': page('https://halvora.in/', 'placeholder-nginx.html', 'A web server’s default page.'),
  'brindle.com': page('https://brindle.com/', 'placeholder-coming-soon.html', 'A “coming soon” page.'),
  'brindle.in': page('https://brindle.in/', 'near-empty.html', 'A near-empty page.'),
  'kesaroils.in': page('https://kesaroils.in/', 'no-title.html', 'A page with text and no title.'),
  'shieldcart.in': {
    ...page('https://shieldcart.in/', 'bot-challenge.html', 'A bot challenge (403 with cf-mitigated).', {
      status: 403,
      headers: { 'cf-mitigated': 'challenge' },
    }),
    read: {
      status: 'not_checked',
      reason: 'blocked',
      method: 'content_parsing_js',
      httpStatus: 403,
      finalUrl: 'https://shieldcart.in/',
      title: null,
      text: null,
    },
  },
  'halvoraskin.com': {
    ...page('https://halvoraskin.com/', 'script-only.html', 'A page that shows its text only with scripts.'),
    read: {
      status: 'not_checked',
      reason: 'script_only',
      method: 'own',
      httpStatus: 200,
      finalUrl: 'https://halvoraskin.com/',
      title: 'Halvora | Skincare made in Jaipur',
      text: null,
    },
  },
} satisfies Record<string, SiteFixture>;

export type SiteFixtureHost = keyof typeof SITE_FIXTURES;

/**
 * What DNS says about the hosts the tests use: the fixtures resolve (to example.com's public
 * address; nothing connects to it), the rest do not.
 */
export const DNS_FIXTURES: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(Object.keys(SITE_FIXTURES).map((host) => [host, ['93.184.215.14']])),
  'www.corvana.com': ['93.184.215.14'],
  'rivalco.com': ['93.184.215.14'],
  // Only the www name has an address.
  'www.oldbrand.in': ['93.184.215.14'],
  'intranet.corvana.com': ['10.0.0.5'],
};

/** Inputs the checks refuse before any lookup, and how (F8-03, F8-17). */
export const INPUT_FIXTURES = {
  instagram: 'https://www.instagram.com/corvanacrm/',
  facebook: 'facebook.com/corvana',
  linkedin: 'https://in.linkedin.com/company/corvana',
  x: 'x.com/corvana',
  twitter: 'https://twitter.com/corvana',
  youtube: 'https://www.youtube.com/@corvanacrm',
  rivalWithPath: 'rivalco.com/crm',
  rivalWithPathAndScheme: 'https://www.RivalCo.com/crm/real-estate/?utm_source=x#top',
  typo: 'rivalco.con',
} as const;
