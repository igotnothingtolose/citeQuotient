import { describe, expect, it } from 'vitest';
import {
  accepted,
  domainCheckStatus,
  pageCheck,
  readSiteCheck,
  refusedCheck,
  siteCheckLines,
  siteCheckSummary,
  unresolvedCheck,
  type HomePageRead,
  type SiteCheck,
  type SiteCheckKind,
} from '../src/check';
import { pageContent } from '../src/pages';
import { parseSiteInput } from '../src/sites';
import { INPUT_FIXTURES, SITE_FIXTURES, type SiteFixtureHost } from './fixtures';

const NOW = new Date('2026-12-16T10:00:00Z');

/** The check of a recorded home page, as the worker makes it after DNS resolved. */
function checkOf(host: SiteFixtureHost, kind: SiteCheckKind = 'domain', read?: HomePageRead): SiteCheck {
  const input = parseSiteInput(host);
  if (!input.ok) throw new Error(`${host} is not a domain`);
  return pageCheck({ kind, input: host, now: NOW }, input, host, read ?? SITE_FIXTURES[host].read);
}

function checkInput(raw: string, kind: SiteCheckKind = 'rival'): SiteCheck {
  const input = parseSiteInput(raw);
  if (input.ok) throw new Error(`${raw} is a domain`);
  return refusedCheck({ kind, input: raw, now: NOW }, input);
}

describe('the domain check (F8-02, acceptance criterion 2)', () => {
  it('passes a live site and records its final domain after a redirect', () => {
    const check = checkOf('corvana.in');
    expect(check).toMatchObject({
      status: 'live',
      verdict: 'ok',
      dns: 'resolves',
      https: 'ok',
      httpStatus: 200,
      finalHost: 'corvana.com',
      title: 'Corvana CRM India | Sales software for growing teams',
      content: 'real',
      checkedAt: NOW.toISOString(),
    });
    expect(siteCheckLines(check)).toEqual([
      { tone: 'ok', text: 'DNS: corvana.in resolves' },
      { tone: 'ok', text: 'HTTPS 200 · final domain corvana.com' },
      { tone: 'ok', text: 'Title found: “Corvana CRM India | Sales software for growing teams”' },
      { tone: 'ok', text: 'Real content, not parked' },
    ]);
    expect(domainCheckStatus(check)).toBe('live');
    expect(checkOf('corvana.com')).toMatchObject({ status: 'live', finalHost: 'corvana.com' });
  });

  it('blocks a parked domain with a clear message', () => {
    for (const host of ['halvora.com', 'brindle.co.in', 'quillmark.in'] as const) {
      const check = checkOf(host);
      expect(check, host).toMatchObject({ status: 'parked', verdict: 'blocked', content: 'parked' });
      expect(accepted(check)).toBe(false);
      expect(siteCheckLines(check).at(-1)).toMatchObject({
        tone: 'bad',
        text: expect.stringMatching(/^Parked page .*: no real content\. Choose the live site\.$/) as unknown,
      });
    }
    expect(checkOf('quillmark.in').signal).toBe('redirects to sedo.com');
    expect(checkOf('brindle.co.in').signal).toBe('domain for sale');
    expect(checkOf('halvora.com').signal).toBe('parking page');
    expect(siteCheckLines(checkOf('brindle.co.in')).at(-1)?.text).toBe(
      'Parked page (domain for sale): no real content. Choose the live site.',
    );
  });

  it('blocks placeholder, near-empty and untitled pages', () => {
    expect(checkOf('halvora.in')).toMatchObject({ status: 'placeholder', signal: '“Welcome to nginx!”' });
    expect(siteCheckLines(checkOf('halvora.in')).at(-1)?.text).toBe(
      'Placeholder page (“Welcome to nginx!”): no real content. Choose the live site.',
    );
    expect(checkOf('brindle.com')).toMatchObject({ status: 'placeholder', verdict: 'blocked' });
    expect(checkOf('brindle.in')).toMatchObject({ status: 'placeholder', content: 'empty' });
    const untitled = checkOf('kesaroils.in');
    expect(untitled).toMatchObject({ status: 'no_title', verdict: 'blocked', content: 'real' });
    expect(siteCheckLines(untitled)).toContainEqual({
      tone: 'bad',
      text: 'No page title: this does not look like a finished site.',
    });
  });

  it('accepts a site behind bot protection with a warning, since DNS shows it exists', () => {
    const check = checkOf('shieldcart.in');
    expect(check).toMatchObject({ status: 'bot_protected', verdict: 'warn', https: 'bot_protected' });
    expect(accepted(check)).toBe(true);
    expect(siteCheckLines(check)).toEqual([
      { tone: 'ok', text: 'DNS: shieldcart.in resolves' },
      {
        tone: 'warn',
        text: 'HTTPS fetch blocked by bot protection. Accepted with a warning, since DNS shows it exists.',
      },
    ]);
    expect(domainCheckStatus(check)).toBe('bot_protected');
    // Read through Content Parsing instead: still protected, and its content is checked.
    const parsed = checkOf('shieldcart.in', 'domain', {
      ...SITE_FIXTURES['corvana.com'].read,
      method: 'content_parsing_js',
      finalUrl: 'https://shieldcart.in/',
    });
    expect(parsed).toMatchObject({ status: 'bot_protected', verdict: 'warn', content: 'real' });
  });

  it('accepts a page that needs scripts, saying its content was not checked (SP-35)', () => {
    const check = checkOf('halvoraskin.com');
    expect(check).toMatchObject({ status: 'live', verdict: 'warn', content: 'unknown' });
    expect(siteCheckLines(check).at(-1)).toEqual({
      tone: 'warn',
      text: 'Content not checked: the page shows its text only with scripts.',
    });
  });

  it('accepts a site whose robots.txt keeps us out, as not checked', () => {
    const check = checkOf('corvana.com', 'domain', {
      status: 'not_checked',
      reason: 'robots',
      method: 'own',
      httpStatus: null,
      finalUrl: 'https://corvana.com/',
      title: null,
      text: null,
    });
    expect(check).toMatchObject({ status: 'robots', verdict: 'warn' });
    expect(domainCheckStatus(check)).toBe('not_checked');
  });

  it('rejects a site that does not answer 200', () => {
    const failed = (reason: string, httpStatus: number | null): SiteCheck =>
      checkOf('corvana.com', 'domain', {
        status: 'not_checked',
        reason,
        method: 'own',
        httpStatus,
        finalUrl: 'https://corvana.com/',
        title: null,
        text: null,
      });
    expect(failed('not_found', 404)).toMatchObject({ status: 'unreachable', verdict: 'blocked' });
    expect(siteCheckLines(failed('not_found', 404))[1]).toEqual({
      tone: 'bad',
      text: 'https://corvana.com answers “not found” (404).',
    });
    expect(siteCheckLines(failed('server_error', 502))[1]?.text).toBe(
      'https://corvana.com answers with a server error (502). Try again later.',
    );
    expect(siteCheckLines(failed('timeout', null))[1]?.text).toMatch(/did not answer within 10 seconds/);
    expect(siteCheckLines(failed('unreachable', null))[1]?.text).toBe(
      'https://corvana.com could not be opened over HTTPS.',
    );
  });

  it('rejects an unresolvable domain, and one that points to a private network', () => {
    const input = parseSiteInput('corvana-crm.com');
    if (!input.ok) throw new Error('not a domain');
    const gone = unresolvedCheck(
      { kind: 'domain', input: 'corvana-crm.com', now: NOW },
      input,
      'unresolvable',
    );
    expect(gone).toMatchObject({ status: 'unresolvable', verdict: 'blocked', dns: 'unresolvable' });
    expect(siteCheckLines(gone)).toEqual([
      { tone: 'bad', text: 'corvana-crm.com does not resolve, so there is no site there.' },
    ]);
    const inside = unresolvedCheck({ kind: 'domain', input: 'corvana-crm.com', now: NOW }, input, 'private');
    expect(inside).toMatchObject({ status: 'invalid', verdict: 'blocked' });
    expect(siteCheckSummary(inside)).toBe('Private address');
    const dnsDown = unresolvedCheck({ kind: 'domain', input: 'corvana-crm.com', now: NOW }, input, 'error');
    expect(siteCheckSummary(dnsDown)).toBe('DNS lookup failed');
  });
});

describe('the rival checks (F8-03, acceptance criterion 3)', () => {
  it('keeps a rival typed with a path as its host and product page', () => {
    const input = parseSiteInput(INPUT_FIXTURES.rivalWithPath);
    if (!input.ok) throw new Error('not a domain');
    const check = pageCheck(
      { kind: 'rival', input: INPUT_FIXTURES.rivalWithPath, now: NOW },
      input,
      'rivalco.com',
      { ...SITE_FIXTURES['corvana.com'].read, finalUrl: 'https://rivalco.com/crm' },
    );
    expect(check).toMatchObject({ host: 'rivalco.com', path: '/crm', status: 'live', verdict: 'ok' });
    expect(siteCheckSummary(check)).toBe('Checked');
  });

  it('rejects an Instagram link, and every other profile, with a message', () => {
    const check = checkInput(INPUT_FIXTURES.instagram);
    expect(check).toMatchObject({ status: 'social', verdict: 'blocked', network: 'instagram' });
    expect(siteCheckLines(check)).toEqual([
      { tone: 'bad', text: 'Instagram profile: use the website instead.' },
    ]);
    expect(siteCheckSummary(check)).toBe('Social profile: use the website');
    expect(siteCheckLines(checkInput(INPUT_FIXTURES.linkedin))[0]?.text).toBe(
      'LinkedIn profile: use the website instead.',
    );
  });

  it('flags a misspelt domain as a likely typo, with what was meant', () => {
    const input = parseSiteInput(INPUT_FIXTURES.typo);
    if (!input.ok) throw new Error('not a domain');
    const check = unresolvedCheck(
      { kind: 'rival', input: INPUT_FIXTURES.typo, now: NOW },
      input,
      'unresolvable',
    );
    expect(check).toMatchObject({ status: 'unresolvable', verdict: 'blocked', suggestion: 'rivalco.com' });
    expect(siteCheckLines(check)).toEqual([
      { tone: 'bad', text: 'rivalco.con does not resolve: likely a typo. Did you mean rivalco.com?' },
    ]);
    expect(siteCheckSummary(check)).toBe('Typo? rivalco.com');
  });

  it('applies the parked check to rivals, but never calls a marketplace parked for being one', () => {
    expect(checkOf('halvora.com', 'rival').verdict).toBe('blocked');
    expect(siteCheckLines(checkOf('halvora.com', 'rival')).at(-1)?.text).toMatch(
      /Use the rival’s live site\.$/,
    );
    const sedo = pageContent(
      {
        title: 'Sedo | Buy and sell domains',
        text: 'Make an offer on this domain or list yours for sale.',
        finalUrl: 'https://sedo.com/',
      },
      'sedo.com',
    );
    expect(sedo.content).not.toBe('parked');
  });

  it('says what is wrong with input that is not a domain', () => {
    expect(siteCheckLines(checkInput('asha@corvana.com'))[0]?.text).toBe(
      'That is an email address. Enter the website’s domain, such as brand.com.',
    );
    expect(siteCheckSummary(checkInput('corvana'))).toBe('Not a domain');
    expect(siteCheckLines(checkInput('10.0.0.1'))[0]?.text).toBe(
      'Enter the site’s domain name, not an IP address.',
    );
  });
});

describe('page content', () => {
  it('treats a long page as real whatever it mentions', () => {
    const long = `${'Corvana helps sales teams. '.repeat(100)} Our website is coming soon in Hindi. Domain for sale guides.`;
    expect(
      pageContent({ title: 'Corvana', text: long, finalUrl: 'https://corvana.com/' }, 'corvana.com').content,
    ).toBe('real');
  });

  it('reads parking pages full of advertising links only when they name a parking service', () => {
    expect(
      pageContent(
        {
          title: 'halvora.com',
          text: 'Related searches: CRM, sales. Hosted by parkingcrew.net',
          finalUrl: null,
        },
        'halvora.com',
      ).content,
    ).toBe('parked');
    expect(
      pageContent(
        {
          title: 'Corvana blog',
          text: 'Related links: our CRM guides for small teams in India.',
          finalUrl: null,
        },
        'corvana.com',
      ).content,
    ).toBe('real');
  });
});

describe('a stored check read back', () => {
  it('accepts the current shape and ignores anything else', () => {
    const check = checkOf('corvana.com');
    expect(readSiteCheck(JSON.parse(JSON.stringify(check)))).toEqual(check);
    expect(readSiteCheck(null)).toBeNull();
    expect(readSiteCheck({ ...check, version: 2 })).toBeNull();
    expect(readSiteCheck({ version: 1, kind: 'other' })).toBeNull();
  });
});
