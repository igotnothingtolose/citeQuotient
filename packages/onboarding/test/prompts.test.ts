import { describe, expect, it } from 'vitest';
import { brandedBy, PROMPT_INTENTS, suggestPrompts, type PromptInput } from '../src/prompts';

const KYLAS: PromptInput = {
  brand: 'Kylas',
  category: 'CRM software',
  market: 'IN',
  languages: ['en'],
  rivals: ['Zoho CRM', 'Freshsales', 'LeadSquared'],
};

const intentsOf = (input: PromptInput, language = input.languages[0]) =>
  new Set(
    suggestPrompts(input)
      .filter((p) => p.language === language)
      .map((p) => p.intent),
  );

describe('prompt suggestions (F8-06)', () => {
  it('cover all five intents in each language', () => {
    for (const language of ['en', 'hinglish', 'hi'] as const) {
      expect([...intentsOf({ ...KYLAS, languages: [language] })].sort(), language).toEqual(
        [...PROMPT_INTENTS].sort(),
      );
    }
  });

  it('cover all five intents without rivals', () => {
    for (const language of ['en', 'hinglish', 'hi'] as const) {
      expect(intentsOf({ ...KYLAS, rivals: [], languages: [language] }).size, language).toBe(5);
    }
  });

  it('follow the prototype’s drafted questions in English', () => {
    const texts = suggestPrompts(KYLAS).map((p) => p.text);
    expect(texts).toContain('best crm software in India');
    expect(texts).toContain('Zoho CRM vs Freshsales');
    expect(texts).toContain('best alternative to Zoho CRM');
    expect(texts).toContain('crm software under ₹1,000');
    expect(texts).toContain('Is Kylas good?');
    expect(suggestPrompts({ ...KYLAS, market: 'UK' }).map((p) => p.text)).toContain('crm software under £50');
    expect(suggestPrompts({ ...KYLAS, market: 'US' }).map((p) => p.text)).toContain(
      'cheapest crm software in the US',
    );
  });

  it('write Hinglish in Latin letters and Hindi in Devanagari, as prompts.csv does', () => {
    const hinglish = suggestPrompts({ ...KYLAS, languages: ['hinglish'] });
    expect(hinglish.map((p) => p.text)).toContain('crm software ke liye best option kaunsa hai');
    expect(hinglish.map((p) => p.text)).toContain('Zoho CRM ya Freshsales, kaunsa better hai');
    expect(hinglish.every((p) => !/\p{Script=Devanagari}/u.test(p.text))).toBe(true);
    const hindi = suggestPrompts({ ...KYLAS, category: 'CRM सॉफ्टवेयर', languages: ['hi'] });
    expect(hindi.map((p) => p.text)).toContain('भारत में सबसे अच्छे CRM सॉफ्टवेयर ब्रांड कौन से हैं');
    expect(hindi.every((p) => /\p{Script=Devanagari}/u.test(p.text))).toBe(true);
  });

  it('suggest each language the project tracks, each text once', () => {
    const suggestions = suggestPrompts({ ...KYLAS, languages: ['en', 'hinglish'] });
    expect(new Set(suggestions.map((p) => p.language))).toEqual(new Set(['en', 'hinglish']));
    expect(new Set(suggestions.map((p) => p.text.toLowerCase())).size).toBe(suggestions.length);
    expect(suggestions.every((p) => p.source === 'template')).toBe(true);
  });

  it('mark brand questions, and any prompt naming the client, as branded (F2-03)', () => {
    const suggestions = suggestPrompts({ ...KYLAS, rivals: ['Kylas CRM', 'Zoho CRM'] });
    for (const prompt of suggestions) {
      const namesClient = /kylas/i.test(prompt.text);
      expect(prompt.branded, prompt.text).toBe(prompt.intent === 'brand' || namesClient);
    }
    expect(suggestions.find((p) => p.text === 'Kylas CRM vs Zoho CRM')?.branded).toBe(true);
    expect(suggestions.find((p) => p.text === 'best crm software in India')?.branded).toBe(false);
  });

  it('read the client’s names as the prompt editor does (F2-03)', () => {
    expect(brandedBy('is kylas good for real estate', 'Kylas')).toBe(true);
    expect(brandedBy('best crm for real estate', 'Kylas')).toBe(false);
    expect(brandedBy('plum skincare kaisa hai', 'Plum Goodness', [{ alias: 'Plum' }])).toBe(true);
    // An everyday word counts only with its capitals.
    const plum = [{ alias: 'Plum', matchCase: true }];
    expect(brandedBy('best plum moisturiser', 'Plum Goodness', plum)).toBe(false);
    expect(brandedBy('is Plum moisturiser good', 'Plum Goodness', plum)).toBe(true);
    // The brand's own name counts in any case, as the prompt editor reads it.
    expect(brandedBy('best plum moisturiser', 'Plum', plum)).toBe(true);
  });

  it('use an audit’s questions instead of the templates', () => {
    const suggestions = suggestPrompts({
      ...KYLAS,
      auditQuestions: [
        { text: 'best crm for real estate in india', intent: 'discovery', language: 'en' },
        { text: 'is Kylas worth it', intent: 'brand', language: 'en' },
        { text: 'best crm for real estate in india', intent: 'discovery', language: 'en' },
      ],
    });
    expect(suggestions.map((p) => [p.text, p.source, p.branded])).toEqual([
      ['best crm for real estate in india', 'audit', false],
      ['is Kylas worth it', 'audit', true],
    ]);
  });
});
