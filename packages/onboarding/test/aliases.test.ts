import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fold } from '@cq/extraction/text';
import { parseCsvRecords, REPO_ROOT } from '@cq/fixture-tools';
import { describe, expect, it } from 'vitest';
import {
  categoryWords,
  domainName,
  namesToCheck,
  shortName,
  spellings,
  suggestAliases,
  titleNames,
  withNameChecks,
  type AliasInput,
} from '../src/aliases';

const BRANDS = parseCsvRecords(
  readFileSync(join(REPO_ROOT, 'fixtures/dataforseo-2026-12-04/brands.csv'), 'utf8'),
);

/** The categories as a person would type them in setup. */
const CATEGORY: Record<string, string> = {
  agency_noida: 'digital marketing agency',
  crm_india: 'CRM software',
  skincare_india: 'skincare',
};

/** Sites whose domain spells a name: the domain check gives them. */
const SITES: Record<string, string> = { 'monday CRM': 'monday.com', Plum: 'plumgoodness.com' };

/**
 * Names that only answers give, which step 10's audit hands to setup: a product (Bigin), a parent
 * company (Freshworks), a former name (NoPaperForms) and a misspelling engines make.
 */
const FROM_ANSWERS: Record<string, readonly string[]> = {
  'Zoho CRM': ['Zoho Bigin', 'Bigin'],
  Freshsales: ['Freshworks CRM', 'Freshworks'],
  Meritto: ['NoPaperForms'],
  'Lead Sure Media': ['Leads Sure Media'],
};

const listed = (row: Record<string, string>): string[] => (row.aliases ?? '').split('|').filter(Boolean);
const inputOf = (row: Record<string, string>, answers = false): AliasInput => ({
  name: row.brand!,
  category: CATEGORY[row.category!] ?? null,
  site: SITES[row.brand!] ?? null,
  answerNames: answers ? (FROM_ANSWERS[row.brand!] ?? []) : [],
});
const folded = (input: AliasInput): string[] => suggestAliases(input).map((s) => fold(s.alias).trim());
const missing = (row: Record<string, string>, answers = false): string[] => {
  const got = folded(inputOf(row, answers));
  return listed(row).filter((alias) => !got.includes(fold(alias).trim()));
};

describe('alias suggestions against brands.csv (F8-04)', () => {
  const withAliases = BRANDS.filter((row) => listed(row).length > 0);

  it('suggest every listed alias of five brands across the three categories', () => {
    const five = ['PromotionAdda', 'Bliss Marcom', 'LeadSquared', 'Sell.Do', 'Dot & Key', "Dr. Sheth's"];
    for (const brand of five) {
      const row = BRANDS.find((candidate) => candidate.brand === brand)!;
      expect(missing(row), brand).toEqual([]);
    }
  });

  it('suggest every listed alias that a name or a site spells', () => {
    for (const row of withAliases) {
      if (row.brand! in FROM_ANSWERS) continue;
      expect(missing(row), row.brand).toEqual([]);
    }
  });

  it('suggest the rest once an audit’s answers name them', () => {
    for (const row of withAliases) {
      if (!(row.brand! in FROM_ANSWERS)) continue;
      expect(missing(row).length, row.brand).toBeGreaterThan(0);
      expect(missing(row, true), row.brand).toEqual([]);
      const fromAnswers = suggestAliases(inputOf(row, true)).filter((s) => s.source === 'answers');
      expect(fromAnswers.length, row.brand).toBeGreaterThan(0);
    }
  });

  it('read typographic apostrophes and accents as the matcher does: one suggestion each', () => {
    const reequil = suggestAliases({ name: 'Re’equil' }).map((s) => s.alias);
    expect(reequil).toEqual(['Re’equil', 'Reequil']);
    expect(suggestAliases({ name: 'Lakmé' }).map((s) => s.alias)).toEqual(['Lakmé']);
  });
});

describe('alias spellings', () => {
  it('write & as "and" and joined, apostrophes and periods dropped, hyphens as spaces', () => {
    expect(spellings('Dot & Key')).toEqual(['Dot & Key', 'Dot and Key', 'Dot&Key']);
    expect(spellings("Dr. Sheth's")).toEqual(["Dr. Sheth's", 'Dr. Sheths', "Dr Sheth's", 'Dr Sheths']);
    expect(spellings('La Roche-Posay')).toEqual(['La Roche-Posay', 'La Roche Posay']);
  });

  it('split joined words of three letters or more, and join two-word names', () => {
    expect(spellings('PromotionAdda')).toEqual(['PromotionAdda', 'Promotion Adda']);
    expect(spellings('CeraVe')).toEqual(['CeraVe']);
    expect(spellings('Bliss Marcom')).toEqual(['Bliss Marcom', 'BlissMarcom']);
    expect(spellings('Lead Sure Media', 'digital marketing agency')).toContain('LeadSure Media');
    expect(spellings('The Derma Co')).toEqual(['The Derma Co']);
  });

  it('keep a domain-like name whole', () => {
    expect(spellings('monday.com')).toEqual(['monday.com']);
    expect(spellings('Sell.Do')).toEqual(['Sell.Do', 'Sell Do']);
  });

  it('drop "The" and the company and category words at the end', () => {
    expect(shortName('The Derma Co')).toBe('Derma Co');
    expect(shortName('Wildnet Technologies')).toBe('Wildnet');
    expect(shortName('monday CRM', 'CRM software')).toBe('monday');
    expect(shortName('Zeetech Media')).toBe('Zeetech');
    // A name that would be left too short keeps its words.
    expect(shortName('BM Digital')).toBe('BM Digital');
    expect(categoryWords('CRM software for the real estate')).toEqual(['crm', 'software', 'real', 'estate']);
  });

  it('add the category’s acronym after a name without it', () => {
    expect(suggestAliases({ name: 'HubSpot', category: 'CRM software' }).map((s) => s.alias)).toContain(
      'HubSpot CRM',
    );
    expect(suggestAliases({ name: 'Zoho CRM', category: 'CRM software' }).map((s) => s.alias)).toEqual([
      'Zoho CRM',
      'Zoho',
    ]);
  });
});

describe('names from the site', () => {
  it('take the parts of the title that name the brand', () => {
    expect(titleNames('Plum Goodness | 100% Vegan Skincare in India', 'Plum', 'plumgoodness.com')).toEqual([
      'Plum Goodness',
    ]);
    expect(titleNames('Home - LeadSquared', 'LeadSquared', 'leadsquared.com')).toEqual(['LeadSquared']);
    expect(
      titleNames('Welcome to Dot & Key Skincare – Official Site', 'Dot & Key', 'dotandkey.com', 'skincare'),
    ).toEqual(['Dot & Key']);
    expect(titleNames('Best CRM for small business', 'Kylas', 'kylas.io')).toEqual([]);
    expect(titleNames(null, 'Kylas')).toEqual([]);
  });

  it('read a longer name from a domain that starts with the brand’s', () => {
    expect(domainName('plumgoodness.com', 'Plum')).toBe('Plum Goodness');
    expect(domainName('plum.in', 'Plum')).toBeNull();
    expect(domainName('zohocrm.com', 'Zoho')).toBeNull();
  });

  it('list the site’s names and domain with their sources', () => {
    const suggestions = suggestAliases({
      name: 'Plum',
      site: 'plumgoodness.com',
      title: 'Plum Goodness | 100% Vegan Skincare in India',
      category: 'skincare',
    });
    expect(suggestions.map((s) => [s.alias, s.source])).toEqual([
      ['Plum', 'brand_name'],
      ['Plum Goodness', 'site_title'],
      ['PlumGoodness', 'site_title'],
      ['plumgoodness.com', 'domain'],
    ]);
    expect(suggestions.every((s) => s.script === 'latin' && !s.generic)).toBe(true);
  });

  it('mark acronyms as matched by case', () => {
    const [wati] = suggestAliases({ name: 'WATI' });
    expect(wati).toMatchObject({ alias: 'WATI', matchCase: true });
    expect(suggestAliases({ name: 'Kylas' })[0]).toMatchObject({ matchCase: false });
  });

  it('send the LLM each name once, without other spellings or the domain', () => {
    expect(
      namesToCheck({
        name: 'Plum',
        site: 'plumgoodness.com',
        title: 'Plum Goodness | Vegan Skincare',
        category: 'skincare',
      }),
    ).toEqual(['Plum', 'Plum Goodness']);
    expect(namesToCheck({ name: 'The Derma Co' })).toEqual(['The Derma Co', 'Derma Co']);
  });
});

describe('the LLM’s checks (F8-04)', () => {
  const suggestions = suggestAliases({ name: 'Plum', site: 'plumgoodness.com', category: 'skincare' });

  it('match everyday words by case, near a word of the category', () => {
    const checked = withNameChecks(
      suggestions,
      [{ name: 'Plum', devanagari: ['प्लम'], generic: true }],
      'skincare',
    );
    expect(checked[0]).toMatchObject({
      alias: 'Plum',
      generic: true,
      matchCase: true,
      contextWords: ['skincare'],
    });
    // The domain is never an everyday word.
    expect(checked.find((s) => s.source === 'domain')).toMatchObject({ generic: false });
  });

  it('add Devanagari spellings after the Latin names, as suggestions', () => {
    const checked = withNameChecks(
      suggestions,
      [
        { name: 'Plum', devanagari: ['प्लम'], generic: true },
        { name: 'Plum Goodness', devanagari: ['प्लम गुडनेस', 'प्लम'], generic: false },
      ],
      'skincare',
    );
    const devanagari = checked.filter((s) => s.script === 'devanagari');
    expect(devanagari.map((s) => [s.alias, s.source, s.generic])).toEqual([
      ['प्लम', 'transliteration', true],
      ['प्लम गुडनेस', 'transliteration', false],
    ]);
    expect(checked.indexOf(devanagari[0]!)).toBeGreaterThan(
      checked.findLastIndex((s) => s.script === 'latin'),
    );
  });

  it('change nothing without checks', () => {
    expect(withNameChecks(suggestions, [], 'skincare')).toEqual(suggestions);
  });
});
