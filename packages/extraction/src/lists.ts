import type { SourceSubtype } from '@cq/core';
import { withinDomain } from './domains';

/**
 * The fixed source lists classification checks before it asks the model (step 05 section 4.3,
 * F3-06, F3-12): the community list, and well-known review sites, news sites, directories and
 * marketplaces for the three markets. A domain covers its subdomains; the most specific entry wins,
 * so `agencies.semrush.com` (Semrush's agency directory) is a directory while the rest of
 * `semrush.com` is an unlabelled third party. Anything not listed here is an unseen domain, which
 * the per-domain classifier labels once and caches. A project's own labels override all of it.
 */

/** A listed source: a community site, or a third party of a known kind. */
export type ListedSource =
  { readonly class: 'community' } | { readonly class: 'third_party'; readonly subtype: SourceSubtype };

/** Reddit, Quora, YouTube and the Q&A forums (F3-06's community list). */
export const COMMUNITY_DOMAINS: readonly string[] = [
  'reddit.com',
  'redd.it',
  'quora.com',
  'youtube.com',
  'youtu.be',
  'stackoverflow.com',
  'stackexchange.com',
  'superuser.com',
  'serverfault.com',
  'askubuntu.com',
];

/** Hosts that are forums whatever the site: `forum.`, `forums.`, `community.`, `discuss.` ... */
const FORUM_HOST = /^(?:forum|forums|community|communities|discuss|discussions|discourse)\./;

export const LISTED_SUBTYPES: Readonly<Record<SourceSubtype, readonly string[]>> = {
  review_site: [
    'g2.com',
    'capterra.com',
    'capterra.in',
    'capterra.co.uk',
    'getapp.com',
    'getapp.in',
    'softwareadvice.com',
    'softwaresuggest.com',
    'softwareworld.co',
    'techjockey.com',
    'techimply.com',
    'trustradius.com',
    'trustpilot.com',
    'mouthshut.com',
    'goodfirms.co',
    'clutch.co',
    'designrush.com',
    'sortlist.com',
    'sortlist.in',
    'sortlist.co.uk',
    'themanifest.com',
    'gartner.com',
    'glassdoor.com',
    'glassdoor.co.in',
    'ambitionbox.com',
  ],
  news: [
    'timesofindia.indiatimes.com',
    'economictimes.indiatimes.com',
    'livemint.com',
    'business-standard.com',
    'thehindu.com',
    'thehindubusinessline.com',
    'hindustantimes.com',
    'indianexpress.com',
    'financialexpress.com',
    'moneycontrol.com',
    'ndtv.com',
    'news18.com',
    'indiatoday.in',
    'businesstoday.in',
    'yourstory.com',
    'inc42.com',
    'entrackr.com',
    'forbesindia.com',
    'forbes.com',
    'techcrunch.com',
    'theverge.com',
    'wired.com',
    'reuters.com',
    'bloomberg.com',
    'cnbc.com',
    'businessinsider.com',
    'businessinsider.in',
    'nytimes.com',
    'wsj.com',
    'washingtonpost.com',
    'theguardian.com',
    'bbc.com',
    'bbc.co.uk',
    'independent.co.uk',
    'telegraph.co.uk',
    'ft.com',
    'cnn.com',
    'vogue.in',
    'elle.in',
    'femina.in',
    'cosmopolitan.in',
    'grazia.co.in',
  ],
  directory: [
    'agencies.semrush.com',
    'justdial.com',
    'sulekha.com',
    'indiamart.com',
    'tradeindia.com',
    'yelp.com',
    'yellowpages.com',
    'yell.com',
    'crunchbase.com',
    'zaubacorp.com',
    'tofler.in',
    'tracxn.com',
    'manta.com',
    'bbb.org',
  ],
  marketplace: [
    'amazon.in',
    'amazon.com',
    'amazon.co.uk',
    'flipkart.com',
    'nykaa.com',
    'myntra.com',
    'purplle.com',
    'tirabeauty.com',
    'ajio.com',
    'meesho.com',
    'snapdeal.com',
    'jiomart.com',
    'bigbasket.com',
    'blinkit.com',
    'zeptonow.com',
    'tatacliq.com',
    'ndtvshopping.com',
    'smytten.com',
    '1mg.com',
    'netmeds.com',
    'pharmeasy.in',
    'apollopharmacy.in',
    'sephora.com',
    'sephora.in',
    'ulta.com',
    'boots.com',
    'superdrug.com',
    'lookfantastic.com',
    'walmart.com',
    'target.com',
    'ebay.com',
    'ebay.co.uk',
    'etsy.com',
    'play.google.com',
    'apps.apple.com',
    'appsumo.com',
  ],
};

const LISTED: ReadonlyMap<string, ListedSource> = new Map<string, ListedSource>([
  ...COMMUNITY_DOMAINS.map((domain): [string, ListedSource] => [domain, { class: 'community' }]),
  ...Object.entries(LISTED_SUBTYPES).flatMap(([subtype, domains]) =>
    domains.map((domain): [string, ListedSource] => [
      domain,
      { class: 'third_party', subtype: subtype as SourceSubtype },
    ]),
  ),
]);

/** What the fixed lists say about a host (lower case, without `www.`), or undefined. */
export function listedSource(host: string): ListedSource | undefined {
  let best: { domain: string; source: ListedSource } | undefined;
  for (const [domain, source] of LISTED) {
    if (withinDomain(host, domain) && (best === undefined || domain.length > best.domain.length)) {
      best = { domain, source };
    }
  }
  if (best) return best.source;
  return FORUM_HOST.test(host) ? { class: 'community' } : undefined;
}
