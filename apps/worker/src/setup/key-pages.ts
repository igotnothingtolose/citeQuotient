import { FACT_PAGE_PATHS, type FactPage, type FactPageRead, type ReadPage } from '@cq/onboarding';
import type { PageRead } from './site-check';

/**
 * A site's key pages, as the facts sheet (step 07, F8-05) and the instant audit (step 10, F1-06) read
 * them: the home page, then each other page at its usual addresses on the site the home page ended
 * on. Every read goes through the page fetcher, so robots.txt, the private-network guard and the
 * page cache apply; a page that cannot be read is "not checked" with the fetcher's reason (SP-35).
 */

/** A key page that was looked for. */
export interface KeyPage extends FactPageRead {
  /**
   * Its title and text, when it could be read. `jsonLd` is its structured data, or null when only its
   * text reached us (DataForSEO read it for us), so nothing can be said about its markup.
   */
  readonly read: (ReadPage & { readonly jsonLd: readonly unknown[] | null }) | null;
  /** None of its usual addresses has a page: the site has none, as far as we can tell. */
  readonly missing: boolean;
}

export const readable = (page: PageRead): boolean =>
  page.status === 'ok' && page.text !== null && page.text.trim() !== '';

/** A page's structured data; null when only its text reached us. */
export const markupOf = (page: PageRead): readonly unknown[] | null => {
  const jsonLd = page.jsonLd ?? [];
  return page.method === 'own' || jsonLd.length > 0 ? jsonLd : null;
};

const sameUrl = (a: string | null, b: string | null): boolean => {
  if (a === null || b === null) return false;
  const strip = (url: string) => url.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  return strip(a) === strip(b);
};

/**
 * Reads the home page, then the pages wanted, all at once; each page's addresses are tried in
 * order. `readPage` gets the address and a name for the read: "home", "about:/about-us".
 */
export async function readKeyPages(
  readPage: (url: string, name: string) => Promise<PageRead>,
  homeUrl: string,
  wanted: readonly Exclude<FactPage, 'home'>[],
): Promise<KeyPage[]> {
  const home = await readPage(homeUrl, 'home');
  const homeAt = home.finalUrl ?? homeUrl;
  const found = (page: FactPage, at: string, got: PageRead): KeyPage => ({
    page,
    url: at,
    status: 'ok',
    reason: null,
    read: { page, url: at, title: got.title, text: got.text!, jsonLd: markupOf(got) },
    missing: false,
  });
  if (!readable(home)) {
    const reason = home.reason ?? home.status;
    return [{ page: 'home', url: homeAt, status: 'not_checked', reason, read: null, missing: false }];
  }
  // The site as the home page's redirects left it: https://www.corvana.com, say.
  const origin = new URL(homeAt).origin;
  const others = await Promise.all(
    wanted.map(async (page): Promise<KeyPage> => {
      const reasons: string[] = [];
      for (const path of FACT_PAGE_PATHS[page]) {
        const url = `${origin}${path}`;
        const got = await readPage(url, `${page}:${path}`);
        // A site that answers every address with its home page has no such page.
        if (readable(got) && !sameUrl(got.finalUrl, homeAt)) return found(page, got.finalUrl ?? url, got);
        reasons.push(readable(got) ? 'not_found' : (got.reason ?? got.status));
      }
      return {
        page,
        url: `${origin}${FACT_PAGE_PATHS[page][0]}`,
        status: 'not_checked',
        reason: reasons.at(-1) ?? 'not_found',
        read: null,
        missing: reasons.every((reason) => reason === 'not_found'),
      };
    }),
  );
  return [found('home', homeAt, home), ...others];
}
