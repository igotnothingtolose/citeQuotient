import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BotPage from '../app/(public)/bot/page';

describe('the page the fetcher’s user agent links to (SP-25)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('shows the full user agent, how to stop the fetcher and how to reach us', () => {
    vi.stubEnv('APP_URL', 'https://app.example.com');
    const html = renderToStaticMarkup(BotPage());
    expect(html).toContain('CiteQuotientBot/1.0 (+https://app.example.com/bot)');
    expect(html).toContain('User-agent: CiteQuotientBot\nDisallow: /');
    expect(html).toContain('Content Parsing');
    expect(html).toContain('href="/contact"');
  });

  it('names the product token when APP_URL is not set', () => {
    vi.stubEnv('APP_URL', '');
    const html = renderToStaticMarkup(BotPage());
    expect(html).toContain('CiteQuotientBot/1.0');
    expect(html).toContain('followed by the address of this page');
    expect(html).not.toContain('localhost');
  });
});
