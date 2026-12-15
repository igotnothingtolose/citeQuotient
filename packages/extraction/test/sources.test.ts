import { describe, expect, it } from 'vitest';
import { bareHost, belongsTo, cleanUrl, listedSource, siteOf, withinPath } from '../src';

function clean(raw: string | null): string | null {
  return cleanUrl(raw)?.href ?? null;
}

describe('cleanUrl (F3-05)', () => {
  it('unwraps google.com/url redirects and drops tracking parameters and fragments', () => {
    expect(
      clean(
        'https://www.google.com/url?sa=t&q=https://www.corvana.com/pricing%3Futm_source%3Dnews%26plan%3Dpro&ved=x',
      ),
    ).toBe('https://www.corvana.com/pricing?plan=pro');
    expect(clean('https://www.google.co.in/url?url=https://corvana.in/&rct=j')).toBe('https://corvana.in/');
  });

  it("unwraps Google Translate's links and proxy hosts", () => {
    expect(
      clean(
        'https://translate.google.com/translate?u=https://www.salesforce.com/in/crm/real-estate-crm/&hl=hi&sl=en&tl=hi&client=srp#:~:text=Salesforce',
      ),
    ).toBe('https://www.salesforce.com/in/crm/real-estate-crm/');
    expect(clean('https://www-corvana-com.translate.goog/blog/crm?_x_tr_sl=en&_x_tr_tl=hi&page=2')).toBe(
      'https://www.corvana.com/blog/crm?page=2',
    );
    expect(clean('https://best--crm-guide-in.translate.goog/top?_x_tr_hl=hi')).toBe(
      'https://best-crm.guide.in/top',
    );
  });

  it("drops ChatGPT's utm_source and Google's srsltid but keeps other parameters in order", () => {
    expect(clean('https://itsanay.com/crm/?utm_source=chatgpt.com')).toBe('https://itsanay.com/crm/');
    expect(clean('https://Shop.Example.COM/p?id=7&srsltid=AfmBOo&b=2#reviews')).toBe(
      'https://shop.example.com/p?id=7&b=2',
    );
  });

  it('keeps a wrapper whose target is not an absolute URL, and rejects what is not http(s)', () => {
    expect(clean('https://www.google.com/url?q=/search?q=crm')).toBe(
      'https://www.google.com/url?q=/search?q=crm',
    );
    expect(clean('example.com/page')).toBe('https://example.com/page');
    expect(clean('javascript:alert(1)')).toBeNull();
    expect(clean('mailto:sales@corvana.com')).toBeNull();
    expect(clean('')).toBeNull();
    expect(clean(null)).toBeNull();
  });

  it('lists hosts in lower case without www', () => {
    expect(bareHost('WWW.Corvana.com.')).toBe('corvana.com');
    expect(bareHost('blog.corvana.com')).toBe('blog.corvana.com');
  });
});

describe('sites (F3-06, F3-13)', () => {
  const corvana = siteOf('corvana.com');

  it('finds the registered domain through the Public Suffix List', () => {
    expect(siteOf('blog.corvana.co.in')).toEqual({
      host: 'blog.corvana.co.in',
      site: 'corvana.co.in',
      name: 'corvana',
      country: true,
    });
    expect(siteOf('www.corvana.com')).toMatchObject({
      host: 'corvana.com',
      site: 'corvana.com',
      country: false,
    });
    expect(siteOf('pmc.ncbi.nlm.nih.gov').site).toBe('nih.gov');
  });

  it('counts subdomains and country sites as belonging to a registered domain', () => {
    expect(belongsTo(siteOf('blog.corvana.com'), corvana)).toBe('host');
    expect(belongsTo(siteOf('corvana.com'), corvana)).toBe('host');
    expect(belongsTo(siteOf('corvana.in'), corvana)).toBe('country');
    expect(belongsTo(siteOf('shop.corvana.co.uk'), corvana)).toBe('country');
  });

  it('does not count look-alikes, generic country codes or other sites on a platform', () => {
    expect(belongsTo(siteOf('notcorvana.com'), corvana)).toBeNull();
    expect(belongsTo(siteOf('corvana.net'), corvana)).toBeNull();
    expect(belongsTo(siteOf('corvana.io'), corvana)).toBeNull();
    expect(belongsTo(siteOf('corvana.co'), corvana)).toBeNull();
    // A listed subdomain covers only itself and below, never its siblings or country sites.
    const app = siteOf('app.corvana.com');
    expect(belongsTo(siteOf('blog.corvana.com'), app)).toBeNull();
    expect(belongsTo(siteOf('corvana.in'), app)).toBeNull();
    expect(belongsTo(siteOf('eu.app.corvana.com'), app)).toBe('host');
  });

  it('narrows a rival to its product path, allowing a locale segment', () => {
    expect(withinPath('/crm', '/crm')).toBe(true);
    expect(withinPath('/crm/pricing', '/crm/')).toBe(true);
    expect(withinPath('/in/crm/real-estate-crm/', '/crm')).toBe(true);
    expect(withinPath('/en-gb/crm/', '/CRM')).toBe(true);
    expect(withinPath('/crm-software', '/crm')).toBe(false);
    expect(withinPath('/books', '/crm')).toBe(false);
  });
});

describe('listedSource (F3-06, F3-13)', () => {
  it('knows the community list and forum hosts', () => {
    expect(listedSource('reddit.com')).toEqual({ class: 'community' });
    expect(listedSource('old.reddit.com')).toEqual({ class: 'community' });
    expect(listedSource('youtu.be')).toEqual({ class: 'community' });
    expect(listedSource('hi.quora.com')).toEqual({ class: 'community' });
    expect(listedSource('forum.example.org')).toEqual({ class: 'community' });
    expect(listedSource('community.example.com')).toEqual({ class: 'community' });
  });

  it('sets sub-types, the most specific entry winning', () => {
    expect(listedSource('amazon.in')).toEqual({ class: 'third_party', subtype: 'marketplace' });
    expect(listedSource('nykaa.com')).toEqual({ class: 'third_party', subtype: 'marketplace' });
    expect(listedSource('g2.com')).toEqual({ class: 'third_party', subtype: 'review_site' });
    expect(listedSource('economictimes.indiatimes.com')).toEqual({ class: 'third_party', subtype: 'news' });
    expect(listedSource('justdial.com')).toEqual({ class: 'third_party', subtype: 'directory' });
    expect(listedSource('agencies.semrush.com')).toEqual({ class: 'third_party', subtype: 'directory' });
    expect(listedSource('semrush.com')).toBeUndefined();
    expect(listedSource('bestcrmguide.in')).toBeUndefined();
  });
});
