import { describe, expect, it } from 'vitest';
import { isPublicAddress } from '../src/fetcher/address';
import { safeGet, urlRefusal } from '../src/fetcher/http';
import { normalizeUrl } from '../src/fetcher/url';

describe('the fetcher reaches the public internet only', () => {
  it('refuses private, local, link-local, metadata and reserved addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fd12:3456:789a::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '::7f00:1',
      '[::1]',
      'not-an-address',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of [
      '8.8.8.8',
      '1.1.1.1',
      '2606:4700:4700::1111',
      '142.250.183.14',
      '::ffff:8.8.8.8',
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  it('refuses addresses before trying them: other schemes, credentials, private IP literals', () => {
    expect(urlRefusal(new URL('ftp://example.com/file'))).toBe('unsupported_url');
    expect(urlRefusal(new URL('https://user:secret@example.com/'))).toBe('login');
    expect(urlRefusal(new URL('http://127.0.0.1:8080/'))).toBe('private_address');
    expect(urlRefusal(new URL('http://[::1]/'))).toBe('private_address');
    expect(urlRefusal(new URL('https://example.com/page'))).toBeNull();
  });

  it('refuses a host name that resolves to a private address, when the connection is made', async () => {
    const result = await safeGet(new URL('http://localhost:9/'), {
      userAgent: 'test',
      accept: '*/*',
      maxBytes: 1024,
      maxRedirects: 5,
      signal: AbortSignal.timeout(5000),
    });
    expect(result).toMatchObject({ kind: 'stopped', reason: 'private_address' });
  });
});

describe('normalised URLs (the 30-day cache key)', () => {
  it('ignores case in the host, default ports, fragments, credentials and tracking parameters', () => {
    expect(normalizeUrl(new URL('HTTPS://Example.COM:443/Path/?utm_source=x&b=2&a=1&gclid=y#section'))).toBe(
      'https://example.com/Path/?a=1&b=2',
    );
    expect(normalizeUrl(new URL('https://example.com./a%c3%a9?srsltid=abc'))).toBe(
      'https://example.com/a%C3%A9',
    );
    expect(normalizeUrl(new URL('https://example.com'))).toBe('https://example.com/');
  });

  it('keeps what can change the page: path case, trailing slashes and other parameters', () => {
    expect(normalizeUrl(new URL('https://example.com/Page'))).not.toBe(
      normalizeUrl(new URL('https://example.com/page')),
    );
    expect(normalizeUrl(new URL('https://example.com/page/'))).not.toBe(
      normalizeUrl(new URL('https://example.com/page')),
    );
    expect(normalizeUrl(new URL('https://example.com/?id=1'))).not.toBe(
      normalizeUrl(new URL('https://example.com/?id=2')),
    );
  });
});
