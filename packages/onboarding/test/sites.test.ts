import { describe, expect, it } from 'vitest';
import { parseSiteInput, registeredDomain, socialNetwork, typoSuggestion } from '../src/sites';
import { INPUT_FIXTURES } from './fixtures';

describe('reading what people type as a website (F8-02, F8-03)', () => {
  it('keeps the host, lower case and without www., whatever the person pasted', () => {
    for (const input of [
      'corvana.com',
      'Corvana.com',
      'www.corvana.com',
      'https://www.corvana.com/',
      'http://corvana.com',
      '//corvana.com',
      '  corvana.com.  ',
      'corvana.com:8080',
    ]) {
      expect(parseSiteInput(input), input).toEqual({
        ok: true,
        host: 'corvana.com',
        site: 'corvana.com',
        path: null,
      });
    }
  });

  it('turns a rival typed with a path into its host and a product page', () => {
    expect(parseSiteInput(INPUT_FIXTURES.rivalWithPath)).toEqual({
      ok: true,
      host: 'rivalco.com',
      site: 'rivalco.com',
      path: '/crm',
    });
    expect(parseSiteInput(INPUT_FIXTURES.rivalWithPathAndScheme)).toEqual({
      ok: true,
      host: 'rivalco.com',
      site: 'rivalco.com',
      path: '/crm/real-estate',
    });
    expect(parseSiteInput('rivalco.com//crm//')).toMatchObject({ path: '/crm' });
  });

  it('keeps subdomains and country domains, with their registered domain', () => {
    expect(parseSiteInput('shop.corvana.co.in')).toEqual({
      ok: true,
      host: 'shop.corvana.co.in',
      site: 'corvana.co.in',
      path: null,
    });
    expect(registeredDomain('blog.corvana.co.uk')).toBe('corvana.co.uk');
  });

  it('writes internationalised names in their xn-- form, as the database keeps them', () => {
    expect(parseSiteInput('कोर्वाना.भारत')).toMatchObject({
      ok: true,
      host: expect.stringMatching(/^xn--/) as unknown,
    });
  });

  it('rejects Instagram, Facebook, LinkedIn, X and YouTube profiles with the network named', () => {
    expect(parseSiteInput(INPUT_FIXTURES.instagram)).toEqual({
      ok: false,
      problem: 'social_profile',
      network: 'instagram',
    });
    expect(parseSiteInput(INPUT_FIXTURES.facebook)).toMatchObject({ network: 'facebook' });
    expect(parseSiteInput(INPUT_FIXTURES.linkedin)).toMatchObject({ network: 'linkedin' });
    expect(parseSiteInput(INPUT_FIXTURES.x)).toMatchObject({ network: 'x' });
    expect(parseSiteInput(INPUT_FIXTURES.twitter)).toMatchObject({ network: 'x' });
    expect(parseSiteInput(INPUT_FIXTURES.youtube)).toMatchObject({ network: 'youtube' });
    expect(socialNetwork('m.facebook.com')).toBe('facebook');
    expect(socialNetwork('corvana.com')).toBeNull();
    // A site whose name merely contains a network's name is a site.
    expect(parseSiteInput('xinstagram.com')).toMatchObject({ ok: true });
  });

  it('refuses what is not a domain, saying what it is', () => {
    expect(parseSiteInput('')).toMatchObject({ ok: false, problem: 'empty' });
    expect(parseSiteInput('   ')).toMatchObject({ problem: 'empty' });
    expect(parseSiteInput('corvana')).toMatchObject({ problem: 'not_a_domain' });
    expect(parseSiteInput('localhost:3000')).toMatchObject({ problem: 'not_a_domain' });
    expect(parseSiteInput('corvana crm.com')).toMatchObject({ problem: 'not_a_domain' });
    expect(parseSiteInput('ftp://corvana.com')).toMatchObject({ problem: 'not_a_domain' });
    expect(parseSiteInput('https://user:secret@corvana.com')).toMatchObject({ problem: 'not_a_domain' });
    expect(parseSiteInput('corvana_crm.com')).toMatchObject({ problem: 'not_a_domain' });
    expect(parseSiteInput('192.168.1.10')).toMatchObject({ problem: 'ip_address' });
    expect(parseSiteInput('http://[::1]/')).toMatchObject({ problem: 'ip_address' });
    expect(parseSiteInput('asha@corvana.com')).toMatchObject({ problem: 'email_address' });
    expect(parseSiteInput(`corvana.com/${'a'.repeat(300)}`)).toMatchObject({ problem: 'too_long' });
    expect(parseSiteInput('a'.repeat(501))).toMatchObject({ problem: 'too_long' });
  });
});

describe('typo suggestions (F8-03)', () => {
  it('suggests the ending people meant', () => {
    expect(typoSuggestion(parseSiteInput(INPUT_FIXTURES.typo).ok ? 'rivalco.con' : '')).toBe('rivalco.com');
    expect(typoSuggestion('rivalco.cmo')).toBe('rivalco.com');
    expect(typoSuggestion('rivalco.co.ni')).toBe('rivalco.co.in');
    expect(typoSuggestion('rivalco.co.um')).toBe('rivalco.co.uk');
    expect(typoSuggestion('rivalco.ogr')).toBe('rivalco.org');
    expect(typoSuggestion('ww.rivalco.com')).toBe('rivalco.com');
  });

  it('suggests nothing for an ending that is fine', () => {
    expect(typoSuggestion('rivalco.com')).toBeNull();
    expect(typoSuggestion('rivalco.co.in')).toBeNull();
    expect(typoSuggestion('con')).toBeNull();
  });
});
