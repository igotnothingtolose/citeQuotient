import { pageContent, parkingRedirect, type PageContent } from './pages';
import {
  SOCIAL_NETWORKS,
  typoSuggestion,
  type SiteInput,
  type SiteInputProblem,
  type SocialNetwork,
} from './sites';

/**
 * The domain and rival checks (step 07 section 4.2; F8-02, F8-03, F8-17): what the worker found,
 * its verdict, and the words the setup screens show. A domain must resolve, load over HTTPS with
 * status 200 after redirects, have a title and real content: a parked or placeholder page is
 * blocked, a site behind bot protection is accepted with a warning since DNS shows it exists.
 * Rivals get the same checks; one that does not resolve is flagged as a likely typo.
 */

export const SITE_CHECK_KINDS = ['domain', 'rival'] as const;
export type SiteCheckKind = (typeof SITE_CHECK_KINDS)[number];

/** `private`: every address it resolves to is on a private network. */
export type DnsOutcome = 'resolves' | 'unresolvable' | 'private' | 'error';

/** The home page as the page fetcher stored it (step 04's `pages` row). */
export interface HomePageRead {
  readonly status: 'ok' | 'pdf' | 'video' | 'not_checked';
  /** Why it is "not checked": blocked, robots, not_found, server_error, timeout, script_only ... */
  readonly reason: string | null;
  readonly method: 'own' | 'content_parsing' | 'content_parsing_js';
  readonly httpStatus: number | null;
  readonly finalUrl: string | null;
  readonly title: string | null;
  readonly text: string | null;
}

export type HttpsOutcome = 'ok' | 'bot_protected' | 'robots' | 'failed';

export type SiteStatus =
  | 'live'
  | 'bot_protected'
  | 'robots'
  | 'parked'
  | 'placeholder'
  | 'no_title'
  | 'unreachable'
  | 'unresolvable'
  | 'social'
  | 'invalid';

/** ok: accepted; warn: accepted with a warning; blocked: cannot be saved. */
export type SiteVerdict = 'ok' | 'warn' | 'blocked';

export interface SiteCheck {
  readonly version: 1;
  readonly kind: SiteCheckKind;
  readonly input: string;
  /** The host read from the input, without `www.`; null when the input is not a domain. */
  readonly host: string | null;
  /** The name DNS and HTTPS were tried on: the host, or `www.` and the host when only that resolves. */
  readonly checkedHost: string | null;
  /** A rival's product page (`/crm`); a domain's path is not kept. */
  readonly path: string | null;
  readonly problem: SiteInputProblem | null;
  readonly network: SocialNetwork | null;
  readonly dns: DnsOutcome | null;
  /** "Did you mean …?" for a host that does not resolve. */
  readonly suggestion: string | null;
  readonly https: HttpsOutcome | null;
  readonly httpStatus: number | null;
  /** The page fetcher's reason, when the page was not read. */
  readonly reason: string | null;
  readonly finalUrl: string | null;
  /** Where redirects ended, without `www.`: the final domain the project records. */
  readonly finalHost: string | null;
  readonly title: string | null;
  /** `unknown` when the page was reached but its content could not be read (scripts only). */
  readonly content: PageContent | 'unknown' | null;
  /** What made it parked or a placeholder. */
  readonly signal: string | null;
  readonly status: SiteStatus;
  readonly verdict: SiteVerdict;
  readonly checkedAt: string;
}

interface Base {
  readonly kind: SiteCheckKind;
  readonly input: string;
  readonly now: Date;
}

const EMPTY = {
  version: 1,
  host: null,
  checkedHost: null,
  path: null,
  problem: null,
  network: null,
  dns: null,
  suggestion: null,
  https: null,
  httpStatus: null,
  reason: null,
  finalUrl: null,
  finalHost: null,
  title: null,
  content: null,
  signal: null,
} as const;

/** The input is not a website: nothing was looked up. */
export function refusedCheck(base: Base, input: Extract<SiteInput, { ok: false }>): SiteCheck {
  return {
    ...EMPTY,
    kind: base.kind,
    input: base.input.trim(),
    problem: input.problem,
    network: input.network,
    status: input.problem === 'social_profile' ? 'social' : 'invalid',
    verdict: 'blocked',
    checkedAt: base.now.toISOString(),
  };
}

/** The host did not resolve, or resolved only to private addresses, or DNS could not be asked. */
export function unresolvedCheck(
  base: Base,
  input: Extract<SiteInput, { ok: true }>,
  dns: Exclude<DnsOutcome, 'resolves'>,
): SiteCheck {
  return {
    ...EMPTY,
    kind: base.kind,
    input: base.input.trim(),
    host: input.host,
    checkedHost: input.host,
    path: base.kind === 'rival' ? input.path : null,
    dns,
    suggestion: dns === 'unresolvable' ? typoSuggestion(input.host) : null,
    status: dns === 'private' ? 'invalid' : dns === 'unresolvable' ? 'unresolvable' : 'unreachable',
    verdict: 'blocked',
    checkedAt: base.now.toISOString(),
  };
}

const BOT_REASONS = new Set(['blocked', 'rate_limited']);
const ROBOTS_REASONS = new Set(['robots', 'robots_unreachable']);

/** How the HTTPS fetch went, from the page fetcher's record. */
export function httpsOutcome(page: HomePageRead): HttpsOutcome {
  if (page.status === 'not_checked') {
    if (page.reason !== null && BOT_REASONS.has(page.reason)) return 'bot_protected';
    if (page.reason !== null && ROBOTS_REASONS.has(page.reason)) return 'robots';
    // Answered 200 with a page that needs scripts to show its text: reached, content unread.
    if (page.reason === 'script_only') return 'ok';
    return 'failed';
  }
  // Our own fetch was refused, and DataForSEO Content Parsing read it instead.
  return page.method === 'own' ? 'ok' : 'bot_protected';
}

export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return (
      new URL(url).hostname
        .replace(/^www\./, '')
        .replace(/\.$/, '')
        .toLowerCase() || null
    );
  } catch {
    return null;
  }
}

const clean = (value: string | null): string | null => {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  return text === '' ? null : text.slice(0, 300);
};

/** The host resolved and the home page was asked for: the verdict on what came back. */
export function pageCheck(
  base: Base,
  input: Extract<SiteInput, { ok: true }>,
  checkedHost: string,
  page: HomePageRead,
): SiteCheck {
  const https = httpsOutcome(page);
  const title = clean(page.title);
  const readable =
    (https === 'ok' || https === 'bot_protected') && page.status === 'ok' && page.text !== null;
  const parkedRedirect = parkingRedirect(page.finalUrl, input.site);
  let content: SiteCheck['content'] = null;
  let signal: string | null = null;
  if (parkedRedirect) {
    content = 'parked';
    signal = `redirects to ${parkedRedirect}`;
  } else if (page.status === 'pdf' || page.status === 'video') {
    content = 'placeholder';
    signal = page.status === 'pdf' ? 'a PDF, not a web page' : 'a video, not a web page';
  } else if (readable) {
    ({ content, signal } = pageContent({ title, text: page.text, finalUrl: page.finalUrl }, input.site));
  } else if (https === 'ok') {
    content = 'unknown';
  }

  const status: SiteStatus =
    content === 'parked'
      ? 'parked'
      : content === 'placeholder' || content === 'empty'
        ? 'placeholder'
        : https === 'failed'
          ? 'unreachable'
          : https === 'robots'
            ? 'robots'
            : https === 'bot_protected'
              ? 'bot_protected'
              : title === null
                ? 'no_title'
                : 'live';
  const verdict: SiteVerdict =
    status === 'live'
      ? content === 'unknown'
        ? 'warn'
        : 'ok'
      : status === 'bot_protected' || status === 'robots'
        ? 'warn'
        : 'blocked';
  return {
    ...EMPTY,
    kind: base.kind,
    input: base.input.trim(),
    host: input.host,
    checkedHost,
    path: base.kind === 'rival' ? input.path : null,
    dns: 'resolves',
    https,
    httpStatus: page.httpStatus,
    reason: page.status === 'not_checked' ? page.reason : null,
    finalUrl: page.finalUrl,
    finalHost: hostOf(page.finalUrl) ?? checkedHost.replace(/^www\./, ''),
    title,
    content,
    signal,
    status,
    verdict,
    checkedAt: base.now.toISOString(),
  };
}

/** Whether a checked site can be saved, with or without a warning. */
export const accepted = (check: SiteCheck): boolean => check.verdict !== 'blocked';

/**
 * What a project's own domain records (`project_domains.check_status`): a site behind robots.txt
 * was not read, so it is "not checked" (SP-35). Blocked results are never saved.
 */
export function domainCheckStatus(
  check: SiteCheck,
): 'live' | 'bot_protected' | 'parked' | 'unreachable' | 'not_checked' {
  switch (check.status) {
    case 'live':
      return 'live';
    case 'bot_protected':
      return 'bot_protected';
    case 'robots':
      return 'not_checked';
    case 'parked':
    case 'placeholder':
      return 'parked';
    default:
      return 'unreachable';
  }
}

// Words --------------------------------------------------------------------------------------------

export interface CheckLine {
  readonly tone: 'ok' | 'warn' | 'bad';
  readonly text: string;
}

const PROBLEM_WORDS: Readonly<Record<Exclude<SiteInputProblem, 'social_profile'>, string>> = {
  empty: 'Enter a domain, such as brand.com.',
  too_long: 'That is too long for a domain.',
  not_a_domain: 'Not a domain. Enter one like brand.com.',
  ip_address: 'Enter the site’s domain name, not an IP address.',
  email_address: 'That is an email address. Enter the website’s domain, such as brand.com.',
};

function httpsFailure(check: SiteCheck): string {
  const where = `https://${check.checkedHost ?? check.host ?? ''}`;
  const status = check.httpStatus;
  switch (check.reason) {
    case 'not_found':
      return `${where} answers “not found”${status ? ` (${status})` : ''}.`;
    case 'server_error':
      return `${where} answers with a server error${status ? ` (${status})` : ''}. Try again later.`;
    case 'timeout':
      return `${where} did not answer within 10 seconds. Try again later.`;
    case 'too_many_redirects':
      return `${where} redirects too many times.`;
    case 'login':
      return `${where} asks for a login, so it is not a public site.`;
    case 'private_address':
      return `${where} leads to a private network, not a public website.`;
    case 'http_error':
      return `${where} answers with status ${status ?? 'unknown'}.`;
    default:
      return `${where} could not be opened over HTTPS.`;
  }
}

/** The check, line by line, as the prototype lists it: DNS, HTTPS, title, content. */
export function siteCheckLines(check: SiteCheck): CheckLine[] {
  if (check.problem === 'social_profile') {
    const name = check.network ? SOCIAL_NETWORKS[check.network].name : 'Social';
    return [{ tone: 'bad', text: `${name} profile: use the website instead.` }];
  }
  if (check.problem) return [{ tone: 'bad', text: PROBLEM_WORDS[check.problem] }];

  const host = check.checkedHost ?? check.host ?? '';
  const lines: CheckLine[] = [];
  switch (check.dns) {
    case 'resolves':
      lines.push({ tone: 'ok', text: `DNS: ${host} resolves` });
      break;
    case 'unresolvable': {
      const guess = check.suggestion ? ` Did you mean ${check.suggestion}?` : '';
      lines.push({
        tone: 'bad',
        text:
          check.kind === 'rival'
            ? `${host} does not resolve: likely a typo.${guess}`
            : `${host} does not resolve, so there is no site there.${guess}`,
      });
      return lines;
    }
    case 'private':
      lines.push({ tone: 'bad', text: `${host} points to a private network, not a public website.` });
      return lines;
    case 'error':
      lines.push({ tone: 'bad', text: `We could not look up ${host} just now. Try again in a minute.` });
      return lines;
    default:
      return lines;
  }

  switch (check.https) {
    case 'ok':
      lines.push({
        tone: 'ok',
        text: `HTTPS ${check.httpStatus ?? 200} · final domain ${check.finalHost ?? check.host ?? host}`,
      });
      break;
    case 'bot_protected':
      lines.push({
        tone: 'warn',
        text: 'HTTPS fetch blocked by bot protection. Accepted with a warning, since DNS shows it exists.',
      });
      break;
    case 'robots':
      lines.push({
        tone: 'warn',
        text:
          check.reason === 'robots_unreachable'
            ? 'Its robots.txt could not be read, so the site was not opened. Accepted with a warning, since DNS shows it exists.'
            : 'Its robots.txt asks crawlers like ours not to read the site, so only DNS was checked. Accepted with a warning.',
      });
      break;
    case 'failed':
      lines.push({ tone: 'bad', text: httpsFailure(check) });
      break;
    default:
      break;
  }

  if (check.https === 'ok') {
    lines.push(
      check.title
        ? { tone: 'ok', text: `Title found: “${check.title}”` }
        : { tone: 'bad', text: 'No page title: this does not look like a finished site.' },
    );
  }

  const live = check.kind === 'rival' ? 'Use the rival’s live site.' : 'Choose the live site.';
  switch (check.content) {
    case 'real':
      lines.push({ tone: 'ok', text: 'Real content, not parked' });
      break;
    case 'parked':
      lines.push({
        tone: 'bad',
        text: `Parked page${check.signal ? ` (${check.signal})` : ''}: no real content. ${live}`,
      });
      break;
    case 'placeholder':
    case 'empty':
      lines.push({
        tone: 'bad',
        text: `${check.content === 'empty' ? 'Near-empty page' : 'Placeholder page'}${
          check.signal ? ` (${check.signal})` : ''
        }: no real content. ${live}`,
      });
      break;
    case 'unknown':
      lines.push({
        tone: 'warn',
        text: 'Content not checked: the page shows its text only with scripts.',
      });
      break;
    default:
      break;
  }
  return lines;
}

/** A few words for a list row, as the prototype's rival pills: "Checked", "Typo? rivalco.com". */
export function siteCheckSummary(check: SiteCheck): string {
  switch (check.status) {
    case 'live':
      return 'Checked';
    case 'bot_protected':
      return 'Checked · bot protection';
    case 'robots':
      return 'Checked · robots.txt';
    case 'social':
      return 'Social profile: use the website';
    case 'unresolvable':
      return check.suggestion ? `Typo? ${check.suggestion}` : 'Does not resolve';
    case 'parked':
      return 'Parked page';
    case 'placeholder':
      return 'Placeholder page';
    case 'no_title':
      return 'No page title';
    case 'unreachable':
      return check.dns === 'error' ? 'DNS lookup failed' : 'Not reachable';
    case 'invalid':
      return check.dns === 'private' ? 'Private address' : 'Not a domain';
  }
}

/**
 * A stored check as the web app reads it back: the worker writes `setup_requests.result`, and a row
 * that does not have this shape (an older version) is treated as not checked.
 */
export function readSiteCheck(value: unknown): SiteCheck | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Partial<SiteCheck>;
  if (row.version !== 1) return null;
  if (row.kind !== 'domain' && row.kind !== 'rival') return null;
  if (typeof row.input !== 'string' || typeof row.status !== 'string' || typeof row.verdict !== 'string') {
    return null;
  }
  return value as SiteCheck;
}
