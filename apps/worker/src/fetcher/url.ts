/**
 * The normalised URL a page is cached under (section 4.10): the same page reached through
 * different links shares one cache entry. Lower-case scheme and host, no default port, no
 * fragment, no credentials, no trailing dot on the host, upper-case percent escapes, and the query
 * without tracking parameters, sorted.
 */

/** Parameters that only track the click, such as `utm_source` and Google's `srsltid`. */
const TRACKING =
  /^(?:utm_[a-z0-9_]+|gclid|gclsrc|gbraid|wbraid|dclid|fbclid|msclkid|yclid|twclid|ttclid|li_fat_id|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|igshid|srsltid|ref_src|oly_anon_id|oly_enc_id|vero_id|mkt_tok)$/i;

export function normalizeUrl(input: URL): string {
  const url = new URL(input.href);
  url.hash = '';
  url.username = '';
  url.password = '';
  if (url.hostname.endsWith('.')) url.hostname = url.hostname.slice(0, -1);
  url.pathname = upperEscapes(url.pathname || '/');
  const kept = [...url.searchParams]
    .filter(([key]) => !TRACKING.test(key))
    .sort(([a, aValue], [b, bValue]) => compare(a, b) || compare(aValue, bValue));
  url.search = '';
  for (const [key, value] of kept) url.searchParams.append(key, value);
  return url.href;
}

function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function upperEscapes(value: string): string {
  return value.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
}
