import { describe, expect, it } from 'vitest';
import { continuesWord, fold, foldCased, foldText, maskedRanges, originalRange } from '../src';

describe('fold', () => {
  it('lower-cases and removes Latin accents', () => {
    expect(fold('Lakmé')).toBe('lakme');
    // A macron, and a decomposed accent (e followed by a combining acute), fold the same way.
    expect(fold('Lakmē')).toBe('lakme');
    expect(fold('Lakme\u0301')).toBe('lakme');
    expect(fold('Bioré CRÈME')).toBe('biore creme');
  });

  it('keeps Devanagari letters and signs', () => {
    expect(fold('नोएडा')).toBe('नोएडा'.normalize('NFKD'));
    // A nukta letter decomposes, as it does in the aliases folded the same way.
    expect(fold('ज़')).toBe('ज़');
    expect(fold('ज़')).toBe(fold('ज़'));
  });

  it('folds typographic punctuation, compatibility forms and invisible characters', () => {
    expect(fold('Re’equil')).toBe("re'equil");
    expect(fold('Pond‘s')).toBe("pond's");
    expect(fold('ＣＲＭ')).toBe('crm');
    expect(fold('Dot\u00a0&\u00a0Key')).toBe('dot & key');
    expect(fold('Zo\u200bho')).toBe('zoho');
    expect(fold('Plum™')).toBe('plum ');
    expect(fold('A–B')).toBe('a-b');
  });

  it('keeps case in the case-preserving fold', () => {
    expect(foldCased('Minimalist')).toBe('Minimalist');
    expect(foldCased('Lakmé')).toBe('Lakme');
  });
});

describe('foldText', () => {
  it('maps every folded character back to the original text', () => {
    const original = 'Try Lakme\u0301 or Bioré.';
    const text = foldText(original, []);
    expect(text.folded).toBe('try lakme or biore.');
    const at = text.folded.indexOf('lakme');
    const range = originalRange(text, at, at + 'lakme'.length);
    // The decomposed accent belongs to the "e": the highlight covers it.
    expect(original.slice(range.start, range.end)).toBe('Lakme\u0301');
    const biore = text.folded.indexOf('biore');
    const second = originalRange(text, biore, biore + 5);
    expect(original.slice(second.start, second.end)).toBe('Bioré');
  });

  it('maps characters that fold to two or to none', () => {
    const original = 'ﬁne Zo\u200bho';
    const text = foldText(original, []);
    expect(text.folded).toBe('fine zoho');
    const zoho = text.folded.indexOf('zoho');
    const range = originalRange(text, zoho, zoho + 4);
    expect(original.slice(range.start, range.end)).toBe('Zo\u200bho');
    const fine = originalRange(text, 0, 4);
    expect(original.slice(fine.start, fine.end)).toBe('ﬁne');
  });

  it('replaces masked parts with spaces of the same length', () => {
    const original = 'See [zoho.com](https://www.zoho.com/crm) and Zoho.';
    const text = foldText(original);
    expect(text.folded).not.toContain('zoho.com');
    expect(text.folded.trimEnd().endsWith('and zoho.')).toBe(true);
    expect(text.folded.length).toBe(original.length);
  });
});

describe('maskedRanges', () => {
  const masked = (markdown: string): string[] =>
    maskedRanges(markdown).map((range) => markdown.slice(range.start, range.end));

  it('masks link targets but keeps the link text', () => {
    expect(masked('Use [LeadSquared](https://www.leadsquared.com/pricing) today')).toEqual([
      '(https://www.leadsquared.com/pricing)',
    ]);
  });

  it('masks citation chips whole: site names and numbers', () => {
    expect(masked('text.[itsanay.com](https://itsanay.com/x?utm_source=chatgpt.com)')).toEqual([
      '[itsanay.com](https://itsanay.com/x?utm_source=chatgpt.com)',
    ]);
    expect(masked('fact.[[1]](https://www.salesforce.com/in/crm/)[[2]](https://b.example/)')).toEqual([
      '[[1]](https://www.salesforce.com/in/crm/)[[2]](https://b.example/)',
    ]);
    expect(masked('[www.saptone.in](https://www.saptone.in/tools)')).toHaveLength(1);
  });

  it('masks images with their alt text, and bare addresses', () => {
    expect(masked('![Best monday CRM Alternatives](https://img.example/a.png) after')).toEqual([
      '![Best monday CRM Alternatives](https://img.example/a.png)',
    ]);
    expect(masked('see https://www.pipedrive.com/en/pricing now')).toEqual([
      'https://www.pipedrive.com/en/pricing',
    ]);
  });

  it('keeps words such as "Website" and "Directions" as link text', () => {
    const markdown = 'Call[Directions](https://www.google.com/maps/dir//C) [Website](https://adsdad.com/)';
    expect(masked(markdown).every((part) => part.startsWith('('))).toBe(true);
  });
});

describe('continuesWord', () => {
  it('joins letters and digits of the same script', () => {
    expect(continuesWord('m', 'b')).toBe(true);
    expect(continuesWord('m', '2')).toBe(true);
    expect(continuesWord('क', 'ा')).toBe(true);
    expect(continuesWord('क', 'ख')).toBe(true);
  });

  it('lets a Latin alias touch Devanagari text and punctuation', () => {
    expect(continuesWord('m', 'क')).toBe(false);
    expect(continuesWord('क', 'm')).toBe(false);
    expect(continuesWord('m', ' ')).toBe(false);
    expect(continuesWord('m', "'")).toBe(false);
    expect(continuesWord('m', undefined)).toBe(false);
    expect(continuesWord('.', 'a')).toBe(false);
  });
});
