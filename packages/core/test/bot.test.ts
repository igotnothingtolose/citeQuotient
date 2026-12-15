import { describe, expect, it } from 'vitest';
import { BOT_NAME, botPageUrl, botUserAgent } from '../src';

describe('the page fetcher user agent (SP-25)', () => {
  it('names the bot, its version and the contact page', () => {
    expect(botUserAgent('https://app.example.com')).toBe(
      'CiteQuotientBot/1.0 (+https://app.example.com/bot)',
    );
    expect(botUserAgent('https://app.example.com/some/path/')).toBe(
      'CiteQuotientBot/1.0 (+https://app.example.com/bot)',
    );
    expect(botPageUrl('http://localhost:3000')).toBe('http://localhost:3000/bot');
  });

  it('keeps a product token robots.txt files can name: letters, hyphens and underscores only', () => {
    expect(BOT_NAME).toMatch(/^[A-Za-z_-]+$/);
  });

  it('refuses an address that is not a web address', () => {
    expect(() => botPageUrl('ftp://example.com')).toThrow(RangeError);
    expect(() => botPageUrl('not a url')).toThrow();
  });
});
