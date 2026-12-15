import { describe, expect, it } from 'vitest';
import { robotsVerdict } from '../src/fetcher/fetcher';
import { parseRobots, robotsAllows, robotsPath } from '../src/fetcher/robots';

const allows = (file: string, path: string, crawler = 'CiteQuotientBot'): boolean =>
  robotsAllows(parseRobots(file), crawler, path);

describe('robots.txt (RFC 9309)', () => {
  it('obeys the group naming our product token over the * group', () => {
    const file = ['User-agent: *', 'Disallow: /', '', 'User-agent: CiteQuotientBot', 'Allow: /'].join('\n');
    expect(allows(file, '/pricing')).toBe(true);
    expect(allows(file, '/pricing', 'OtherBot')).toBe(false);
  });

  it('falls back to the * group, and allows everything when there is no group for us', () => {
    expect(allows('User-agent: *\nDisallow: /private/', '/private/page')).toBe(false);
    expect(allows('User-agent: *\nDisallow: /private/', '/public')).toBe(true);
    expect(allows('User-agent: GPTBot\nDisallow: /', '/anything')).toBe(true);
    expect(allows('', '/anything')).toBe(true);
  });

  it('matches user-agent lines by product token, case-insensitively', () => {
    expect(allows('User-agent: citequotientbot/1.0\nDisallow: /', '/a')).toBe(false);
    expect(allows('USER-AGENT: CITEQUOTIENTBOT\nDISALLOW: /', '/a')).toBe(false);
    expect(allows('User-agent: CiteQuotient\nDisallow: /', '/a')).toBe(true);
  });

  it('lets consecutive user-agent lines share a group, and combines groups that name us twice', () => {
    const file = [
      'User-agent: GPTBot',
      'User-agent: CiteQuotientBot',
      'Disallow: /a',
      '',
      'User-agent: CiteQuotientBot',
      'Disallow: /b',
    ].join('\n');
    expect(allows(file, '/a')).toBe(false);
    expect(allows(file, '/b')).toBe(false);
    expect(allows(file, '/c')).toBe(true);
    expect(allows(file, '/a', 'GPTBot')).toBe(false);
    expect(allows(file, '/b', 'GPTBot')).toBe(true);
  });

  it('uses the longest matching rule, and allow wins a tie', () => {
    const file = 'User-agent: *\nDisallow: /docs/\nAllow: /docs/public/\nDisallow: /docs/public/secret';
    expect(allows(file, '/docs/x')).toBe(false);
    expect(allows(file, '/docs/public/x')).toBe(true);
    expect(allows(file, '/docs/public/secret.html')).toBe(false);
    expect(allows('User-agent: *\nDisallow: /page\nAllow: /page', '/page')).toBe(true);
  });

  it('reads * as any run of characters and a final $ as the end of the path', () => {
    const file = 'User-agent: *\nDisallow: /*.pdf$\nDisallow: /search*q=\nDisallow: /fish$';
    expect(allows(file, '/files/report.pdf')).toBe(false);
    expect(allows(file, '/files/report.pdf?download=1')).toBe(true);
    expect(allows(file, '/search?lang=en&q=shoes')).toBe(false);
    expect(allows(file, '/fish')).toBe(false);
    expect(allows(file, '/fish/')).toBe(true);
  });

  it('ignores an empty Disallow, comments, other records and rules before any group', () => {
    const file = [
      'Disallow: /before-any-group',
      'User-agent: * # everyone',
      'Crawl-delay: 10',
      'Sitemap: https://example.com/sitemap.xml',
      'Disallow:',
      'Disallow: /tmp # temporary files',
    ].join('\r\n');
    expect(allows(file, '/before-any-group')).toBe(true);
    expect(allows(file, '/tmp/x')).toBe(false);
    expect(allows(file, '/other')).toBe(true);
  });

  it('compares percent-encoded and raw characters alike', () => {
    expect(allows('User-agent: *\nDisallow: /café', '/caf%c3%a9/menu')).toBe(false);
    expect(
      allows('User-agent: *\nDisallow: /caf%C3%A9', robotsPath(new URL('https://example.com/café'))),
    ).toBe(false);
  });

  it('always allows /robots.txt itself', () => {
    expect(allows('User-agent: *\nDisallow: /', '/robots.txt')).toBe(true);
  });

  it('handles a byte-order mark and patterns that would make a regular expression slow', () => {
    expect(allows('\uFEFFUser-agent: *\nDisallow: /x', '/x')).toBe(false);
    const nasty = `User-agent: *\nDisallow: /${'*a'.repeat(200)}b`;
    const started = Date.now();
    expect(allows(nasty, `/${'a'.repeat(2000)}`)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('what a robots.txt answer means for the fetcher', () => {
  it('reads a file, treats a missing one as allowing all and an unreachable one as allowing none', () => {
    expect(robotsVerdict({ http_status: 200, body: 'User-agent: *\nDisallow: /' }, '/a')).toBe('robots');
    expect(robotsVerdict({ http_status: 200, body: 'User-agent: *\nDisallow: /b' }, '/a')).toBe('allowed');
    expect(robotsVerdict({ http_status: 404, body: null }, '/a')).toBe('allowed');
    expect(robotsVerdict({ http_status: 403, body: null }, '/a')).toBe('allowed');
    expect(robotsVerdict({ http_status: 301, body: null }, '/a')).toBe('allowed');
    expect(robotsVerdict({ http_status: 503, body: null }, '/a')).toBe('robots_unreachable');
    expect(robotsVerdict({ http_status: 429, body: null }, '/a')).toBe('robots_unreachable');
    expect(robotsVerdict({ http_status: null, body: null }, '/a')).toBe('robots_unreachable');
  });
});
