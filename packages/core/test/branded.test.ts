import { describe, expect, it } from 'vitest';
import { aliasScript, brandedAliasOf, isBrandedPrompt } from '../src';

describe('isBrandedPrompt (F2-03)', () => {
  const corvana = [{ alias: 'Corvana' }, { alias: 'Corvana CRM' }, { alias: 'कोर्वाना' }];

  it('finds a client alias anywhere in the text, ignoring case', () => {
    expect(isBrandedPrompt('is corvana a good crm', corvana)).toBe(true);
    expect(isBrandedPrompt('Corvana CRM pricing plans', corvana)).toBe(true);
    expect(isBrandedPrompt('best crm for small business in india', corvana)).toBe(false);
  });

  it('matches whole words only', () => {
    expect(isBrandedPrompt('best plumber in pune', [{ alias: 'Plum' }])).toBe(false);
    expect(isBrandedPrompt('plum vs minimalist serum', [{ alias: 'Plum' }])).toBe(true);
    expect(isBrandedPrompt('is dot & key good for oily skin', [{ alias: 'Dot & Key' }])).toBe(true);
    expect(isBrandedPrompt("dr. sheth's sunscreen review", [{ alias: "Dr. Sheth's" }])).toBe(true);
  });

  it('respects match_case for names that are ordinary words', () => {
    const minimalist = [{ alias: 'Minimalist', matchCase: true }];
    expect(isBrandedPrompt('minimalist skincare routine for beginners', minimalist)).toBe(false);
    expect(isBrandedPrompt('is Minimalist niacinamide good', minimalist)).toBe(true);
  });

  it('handles Devanagari aliases and text', () => {
    expect(isBrandedPrompt('कोर्वाना सीआरएम की कीमत क्या है', corvana)).toBe(true);
    expect(isBrandedPrompt('छोटे व्यवसाय के लिए सबसे अच्छा CRM सॉफ्टवेयर कौन सा है', corvana)).toBe(false);
  });

  it('ignores empty aliases', () => {
    expect(isBrandedPrompt('anything', [{ alias: '  ' }])).toBe(false);
  });
});

describe('aliasScript', () => {
  it('tells Devanagari from Latin', () => {
    expect(aliasScript('कोर्वाना')).toBe('devanagari');
    expect(aliasScript('Corvana')).toBe('latin');
    expect(aliasScript("Re'equil")).toBe('latin');
  });
});

describe('brandedAliasOf (F2-03, the prompt dialogs)', () => {
  it('names the alias a prompt contains, by the same whole-word rule', () => {
    const aliases = [{ alias: 'Corvana' }, { alias: ' Corvana CRM ' }, { alias: 'PLUM', matchCase: true }];
    expect(brandedAliasOf('is corvana crm any good', aliases)).toBe('Corvana');
    expect(brandedAliasOf('best crm for a plumber', [{ alias: 'Plum' }])).toBeNull();
    expect(brandedAliasOf('plum vs mamaearth', aliases)).toBeNull();
    expect(brandedAliasOf('PLUM vs Mamaearth', aliases)).toBe('PLUM');
    expect(brandedAliasOf('anything', [{ alias: '  ' }])).toBeNull();
  });
});
