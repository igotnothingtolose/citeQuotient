import { isTrackingParam } from '@cq/core';

/**
 * Cited URLs, cleaned before they are classified (step 05 section 4.3, F3-05, F3-13): wrappers
 * unwrapped (`google.com/url?q=` redirects and Google Translate's proxy, which AI Overviews and AI
 * Mode use for pages shown in another language), tracking parameters dropped, the host in lower
 * case and the fragment gone (Google's `#:~:text=` highlights included). Path and the remaining
 * query keep their order and case: the URL still opens the page the engine cited.
 */

/** `google.com/url`, `www.google.co.in/url` and the other Google search hosts. */
const GOOGLE_SEARCH_HOST = /^(?:www\.)?google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;
/** `translate.google.com/translate?u=` and its country hosts. */
const GOOGLE_TRANSLATE_HOST = /^translate\.google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/;
/** Google Translate's proxy host: `www-example-com.translate.goog` is `www.example.com`. */
const TRANSLATE_PROXY_HOST = /^([a-z0-9-]+)\.translate\.goog$/;
/** The proxy's own parameters (`_x_tr_sl`, `_x_tr_tl`, `_x_tr_hl`, ...). */
const TRANSLATE_PARAM = /^_x_tr_/;
/** Wrappers inside wrappers are unwrapped this many times at most. */
const MAX_UNWRAP = 3;

/** A cited URL after cleaning, or null when it is not an http(s) URL. */
export function cleanUrl(raw: string | null | undefined): URL | null {
  let url = parseUrl(raw, true);
  for (let hop = 0; url !== null && hop < MAX_UNWRAP; hop += 1) {
    const inner = unwrap(url);
    if (inner === null) break;
    url = inner;
  }
  if (url === null) return null;
  url.hash = '';
  url.username = '';
  url.password = '';
  if (url.hostname.endsWith('.')) url.hostname = url.hostname.slice(0, -1);
  const kept = [...url.searchParams].filter(([key]) => !isTrackingParam(key) && !TRANSLATE_PARAM.test(key));
  if (kept.length !== [...url.searchParams].length) {
    url.search = '';
    for (const [key, value] of kept) url.searchParams.append(key, value);
  }
  return url;
}

/** A host as sources are listed and grouped: lower case, no trailing dot, no leading `www.`. */
export function bareHost(host: string): string {
  let out = host.trim().toLowerCase();
  if (out.endsWith('.')) out = out.slice(0, -1);
  return out.startsWith('www.') ? out.slice(4) : out;
}

/**
 * Parses a URL. A bare host (`example.com/page`) gets `https://` when `allowBare` is set; inner URLs
 * of a wrapper must be absolute, or the wrapper is kept as cited.
 */
function parseUrl(raw: string | null | undefined, allowBare: boolean): URL | null {
  const text = raw?.trim() ?? '';
  if (text === '') return null;
  const absolute = /^https?:\/\//i.test(text);
  if (!absolute && !(allowBare && !/^[a-z][a-z0-9+.-]*:/i.test(text))) return null;
  try {
    const url = new URL(absolute ? text : `https://${text}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname === '' ? null : url;
  } catch {
    return null;
  }
}

/** The page a wrapper points to, or null when the URL is not a wrapper. */
function unwrap(url: URL): URL | null {
  const host = url.hostname;
  if (GOOGLE_SEARCH_HOST.test(host) && url.pathname === '/url') {
    return parseUrl(url.searchParams.get('q') ?? url.searchParams.get('url'), false);
  }
  if (GOOGLE_TRANSLATE_HOST.test(host) && url.pathname === '/translate') {
    return parseUrl(url.searchParams.get('u'), false);
  }
  const proxied = TRANSLATE_PROXY_HOST.exec(host);
  if (proxied?.[1]) {
    // Hyphens in the real host are doubled; single hyphens stand for dots.
    const real = proxied[1]
      .split('--')
      .map((part) => part.replaceAll('-', '.'))
      .join('-');
    const inner = parseUrl(`https://${real}${url.pathname}${url.search}`, false);
    return inner;
  }
  return null;
}
