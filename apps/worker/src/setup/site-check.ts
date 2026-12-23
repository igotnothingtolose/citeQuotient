import { lookup as dnsLookup } from 'node:dns/promises';
import {
  pageCheck,
  parseSiteInput,
  refusedCheck,
  unresolvedCheck,
  type DnsOutcome,
  type HomePageRead,
  type SiteCheck,
  type SiteCheckKind,
} from '@cq/onboarding';
import { isPublicAddress, type AddressPolicy } from '../fetcher/address';
import { fetchPage, mayPass, type FetcherDeps } from '../fetcher/fetcher';

/**
 * The domain and rival checks (step 07 section 4.2; F8-02, F8-03): read the input, look the host
 * up in DNS (and its `www.` name when only that resolves), then fetch the home page over HTTPS with
 * step 04's page fetcher, which follows redirects one by one, obeys robots.txt and never reaches a
 * private network. `@cq/onboarding` gives the verdict; nothing typed in a browser is trusted.
 */

export interface SiteRequest {
  readonly id: string;
  readonly workspaceId: string;
  readonly kind: SiteCheckKind;
  readonly input: string;
}

export interface SiteCheckDeps {
  readonly resolve: (host: string) => Promise<DnsOutcome>;
  readonly readHomePage: (url: string, request: SiteRequest) => Promise<HomePageRead>;
  readonly now: () => Date;
}

export async function checkSite(deps: SiteCheckDeps, request: SiteRequest): Promise<SiteCheck> {
  const base = { kind: request.kind, input: request.input };
  const input = parseSiteInput(request.input);
  if (!input.ok) return refusedCheck({ ...base, now: deps.now() }, input);

  const { host, dns } = await reachableHost(deps.resolve, input.host);
  if (dns !== 'resolves') return unresolvedCheck({ ...base, now: deps.now() }, input, dns);

  const page = await deps.readHomePage(`https://${host}/`, request);
  return pageCheck({ ...base, now: deps.now() }, input, host, page);
}

/**
 * The name a site answers on: its own, or its `www.` name when only that has an address, as some
 * sites have. The facts read starts from the same name, so a site the check accepted is read.
 */
export async function reachableHost(
  resolve: (host: string) => Promise<DnsOutcome>,
  host: string,
): Promise<{ readonly host: string; readonly dns: DnsOutcome }> {
  const dns = await resolve(host);
  if (dns !== 'unresolvable') return { host, dns };
  const www = `www.${host}`;
  return (await resolve(www)) === 'resolves' ? { host: www, dns: 'resolves' } : { host, dns };
}

const NOT_FOUND_CODES = new Set(['ENOTFOUND', 'ENODATA', 'EAI_NONAME', 'EAI_NODATA', 'EAI_FAIL']);
export const DNS_TIMEOUT_MS = 5_000;

export interface ResolverOptions {
  /** Tests answer from their own table; the worker asks the system resolver, as the fetcher does. */
  readonly lookup?: (host: string) => Promise<readonly { readonly address: string }[]>;
  readonly allowAddress?: AddressPolicy;
  readonly timeoutMs?: number;
}

/**
 * Looks a host up: it resolves when every address is on the public internet, as the fetcher
 * requires before it connects; a host that exists but points only inside a network is "private".
 */
export function dnsResolver(options: ResolverOptions = {}): (host: string) => Promise<DnsOutcome> {
  const lookup = options.lookup ?? ((host: string) => dnsLookup(host, { all: true, verbatim: true }));
  const allow = options.allowAddress ?? isPublicAddress;
  const timeoutMs = options.timeoutMs ?? DNS_TIMEOUT_MS;
  return async (host) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      const addresses = await Promise.race([
        lookup(host),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(Object.assign(new Error('DNS timeout'), { code: 'ETIMEOUT' })),
            timeoutMs,
          );
        }),
      ]);
      if (addresses.length === 0) return 'unresolvable';
      return addresses.every(({ address }) => allow(address)) ? 'resolves' : 'private';
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      return NOT_FOUND_CODES.has(code) ? 'unresolvable' : 'error';
    } finally {
      clearTimeout(timer);
    }
  };
}

/** A page read again after this long, so a check sees the site as it is now. */
export const SETUP_PAGE_MAX_AGE_MS = 60_000;

/** A page as read, with its structured data (JSON-LD), where an audit looks for FAQ markup. */
export interface PageRead extends HomePageRead {
  readonly jsonLd?: readonly unknown[];
  /** When it was read, and its own `Last-Modified`, by which a site check dates it (step 12). */
  readonly fetchedAt?: Date;
  readonly lastModified?: Date | null;
  /** It could not be read, for a reason that may be gone within the hour. */
  readonly passing?: boolean;
}

/**
 * A page through the page fetcher, as guided setup reads it: stored in the page cache, with a
 * usage event for the workspace (and for a project, when an audit asks) under `usageSource`
 * (F8-21), re-read when the stored copy is older than `maxAgeMs`.
 */
export type SetupPageReader = (
  url: string,
  workspaceId: string,
  usageSource: string,
  projectId?: string,
) => Promise<PageRead>;

export function fetcherPageReader(fetcher: FetcherDeps, maxAgeMs: number): SetupPageReader {
  return async (url, workspaceId, usageSource, projectId) => {
    const result = await fetchPage(fetcher, {
      url,
      workspaceId,
      usageSource,
      maxAgeMs,
      projectId: projectId ?? null,
    });
    const stored = result.normalizedUrl
      ? await fetcher.store.cachedPage(result.normalizedUrl, fetcher.now())
      : null;
    if (!stored) {
      return {
        status: 'not_checked',
        reason: result.reason ?? 'unreachable',
        method: result.method,
        httpStatus: null,
        finalUrl: url,
        title: null,
        text: null,
      };
    }
    return {
      status: stored.status,
      reason: stored.reason,
      method: stored.method,
      httpStatus: stored.http_status,
      finalUrl: stored.final_url ?? url,
      title: stored.title,
      text: stored.text,
      jsonLd: stored.json_ld,
      fetchedAt: new Date(stored.fetched_at),
      lastModified: stored.last_modified === null ? null : new Date(stored.last_modified),
      passing: mayPass(stored),
    };
  };
}

/**
 * The home page through the page fetcher: stored in the page cache (the facts sheet reads it
 * again), with a usage event for the workspace (F8-21), as the fetcher stored it.
 */
export function fetcherHomePage(fetcher: FetcherDeps): SiteCheckDeps['readHomePage'] {
  const read = fetcherPageReader(fetcher, SETUP_PAGE_MAX_AGE_MS);
  return (url, request) => read(url, request.workspaceId, `setup:${request.id}`);
}
