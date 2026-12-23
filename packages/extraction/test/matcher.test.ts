import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCsvRecords } from '@cq/fixture-tools';
import { describe, expect, it } from 'vitest';
import { AliasMatcher, type TrackedBrand } from '../src';
import { categoryBrands, REAL_DIR, storedAnswers } from './support';

const brand = (id: string, aliases: TrackedBrand['aliases'] = [], role: TrackedBrand['role'] = 'rival') => ({
  id,
  name: id,
  role,
  aliases,
});

const names = (matcher: AliasMatcher, text: string, on?: string) =>
  matcher.match(text, { on }).mentions.map((mention) => mention.brandId);

describe('AliasMatcher', () => {
  it('finds every brand in order of first mention, with counts and offsets', () => {
    const matcher = new AliasMatcher([
      brand('Corvana', [], 'client'),
      brand('PipeLoop', [{ alias: 'Pipe Loop' }]),
      brand('Briskly'),
    ]);
    const text = 'Briskly is cheap. PipeLoop and Pipe Loop are one tool; corvana too. Briskly again.';
    const result = matcher.match(text);
    expect(result.mentions.map((m) => [m.brandId, m.firstOffset, m.mentionCount])).toEqual([
      ['Briskly', 0, 2],
      ['PipeLoop', 18, 2],
      ['Corvana', 55, 1],
    ]);
    const spans = result.mentions[1]?.spans ?? [];
    expect(spans.map((span) => text.slice(span.start, span.end))).toEqual(['PipeLoop', 'Pipe Loop']);
  });

  it('matches whole words only', () => {
    const matcher = new AliasMatcher([brand('Plum'), brand('Odoo')]);
    expect(names(matcher, 'Ask a plumber about Odoos or odoo-based tools')).toEqual(['Odoo']);
    expect(names(matcher, 'Plum, Plum.')).toEqual(['Plum']);
    expect(names(matcher, "Plum's serum")).toEqual(['Plum']);
  });

  it('honours match_case: the brand, not the common word', () => {
    const matcher = new AliasMatcher([brand('Minimalist', [{ alias: 'Minimalist', matchCase: true }])]);
    expect(names(matcher, 'a minimalist routine')).toEqual([]);
    expect(names(matcher, 'Try Minimalist SPF 50')).toEqual(['Minimalist']);
  });

  it('folds accents and typographic apostrophes in the answer', () => {
    const matcher = new AliasMatcher([
      brand('Lakme', [{ alias: 'Lakmé' }]),
      brand("Re'equil", [{ alias: 'Reequil' }]),
    ]);
    const text = 'Lakmē Water Light Gel and Re’equil Ultra Matte';
    const result = matcher.match(text);
    expect(result.mentions.map((m) => m.brandId)).toEqual(['Lakme', "Re'equil"]);
    const first = result.mentions[0]?.spans[0];
    expect(first && text.slice(first.start, first.end)).toBe('Lakmē');
  });

  it('matches Devanagari aliases with script-aware boundaries', () => {
    const matcher = new AliasMatcher([
      brand('Mamaearth', [{ alias: 'मामाअर्थ' }]),
      brand('LeadSquared', [{ alias: 'लीडस्क्वेयर्ड' }]),
    ]);
    const text = 'सबसे अच्छा मामाअर्थ का सनस्क्रीन। LeadSquaredका CRM भी अच्छा है, लीडस्क्वेयर्डों नहीं।';
    const result = matcher.match(text);
    // "LeadSquaredका": a Latin alias may touch Devanagari text; "लीडस्क्वेयर्डों" continues the word.
    expect(result.mentions.map((m) => [m.brandId, m.mentionCount])).toEqual([
      ['Mamaearth', 1],
      ['LeadSquared', 1],
    ]);
    const span = result.mentions[0]?.spans[0];
    expect(span && text.slice(span.start, span.end)).toBe('मामाअर्थ');
  });

  it('resolves overlapping aliases leftmost-longest', () => {
    const matcher = new AliasMatcher([
      brand('Zoho CRM', [{ alias: 'Zoho' }, { alias: 'Zoho Bigin' }, { alias: 'Bigin' }]),
      brand('monday CRM', [{ alias: 'monday.com' }]),
    ]);
    const result = matcher.match('Zoho CRM vs Zoho Bigin vs monday.com');
    expect(result.mentions.map((m) => [m.brandId, m.mentionCount])).toEqual([
      ['Zoho CRM', 2],
      ['monday CRM', 1],
    ]);
    expect(result.mentions[0]?.spans.map((span) => span.alias)).toEqual(['Zoho CRM', 'Zoho Bigin']);
  });

  it('counts an alias only inside its date range', () => {
    const matcher = new AliasMatcher([
      brand('Meritto', [
        { alias: 'Meritto', validFrom: '2026-06-01' },
        { alias: 'NoPaperForms', validTo: '2026-05-31' },
      ]),
    ]);
    expect(names(matcher, 'NoPaperForms and Meritto', '2026-12-04')).toEqual(['Meritto']);
    expect(matcher.match('NoPaperForms and Meritto', { on: '2026-12-04' }).mentions[0]?.mentionCount).toBe(1);
    expect(names(matcher, 'NoPaperForms only', '2026-03-01')).toEqual(['Meritto']);
    expect(names(matcher, 'Meritto only', '2026-03-01')).toEqual([]);
  });

  it('a longer alias out of its range does not hide a shorter valid one', () => {
    const matcher = new AliasMatcher([
      brand('Freshsales', [{ alias: 'Freshworks CRM', validTo: '2025-12-31' }, { alias: 'Freshworks' }]),
    ]);
    const result = matcher.match('Freshworks CRM is good', { on: '2026-12-04' });
    expect(result.mentions[0]?.spans.map((span) => span.alias)).toEqual(['Freshworks']);
  });

  it('sends a generic name without a context word to review, not to the mentions', () => {
    const matcher = new AliasMatcher([
      brand('Spark', [{ alias: 'Spark', contextWords: ['email', 'mail app'] }]),
      brand('Notion', [{ alias: 'Notion', contextWords: ['workspace', 'notes'] }]),
    ]);
    const result = matcher.match('This idea will spark growth. Notion is a great workspace for notes.');
    expect(result.mentions.map((m) => m.brandId)).toEqual(['Notion']);
    expect(result.review).toEqual([
      expect.objectContaining({
        brandId: 'Spark',
        alias: 'Spark',
        start: 15,
        end: 20,
        reason: 'no_context_word',
      }),
    ]);
  });

  it('sends a name two tracked brands share to review', () => {
    const matcher = new AliasMatcher([
      brand('Apex CRM', [{ alias: 'Apex' }]),
      brand('Apex Labs', [{ alias: 'Apex' }]),
    ]);
    const result = matcher.match('Apex is popular.');
    expect(result.mentions).toEqual([]);
    expect(result.review.map((item) => [item.brandId, item.reason, item.start, item.end])).toEqual([
      ['Apex CRM', 'shared_alias', 0, 4],
      ['Apex Labs', 'shared_alias', 0, 4],
    ]);
  });

  it('reads a page that says a name over and over without slowing down', () => {
    const matcher = new AliasMatcher([
      brand('Acme One', [{ alias: 'Acme' }], 'client'),
      brand('Acme Two', [{ alias: 'Acme' }]),
      brand('Briskly'),
    ]);
    const { mentions, review } = matcher.match('Acme Briskly '.repeat(50_000));
    expect(mentions.map((mention) => [mention.brandId, mention.mentionCount])).toEqual([['Briskly', 50_000]]);
    expect(review).toHaveLength(100_000);
    expect(new Set(review.map((item) => item.brandId))).toEqual(new Set(['Acme One', 'Acme Two']));
  });

  it('does not count a brand named only in a link target, a citation chip or an image', () => {
    const matcher = new AliasMatcher([
      brand('Salesforce'),
      brand('Foxtale'),
      brand('monday CRM'),
      brand('Zoho'),
    ]);
    const text = [
      'Free tools are easy.[[1]](https://www.salesforce.com/in/crm/)',
      '[foxtale.in](https://foxtale.in/blogs/acne)',
      '![Best monday CRM Alternatives](https://img.example/a.png)',
      'See [Zoho](https://www.zoho.com/crm/).',
    ].join('\n');
    expect(names(matcher, text)).toEqual(['Zoho']);
  });
});

/**
 * The stored answers against `run_test.py`'s simple matcher (results.csv `brands`, brands.csv per
 * category). Every difference is pinned with its reason, so a change in either shows up here.
 */
describe('the 360 stored answers against run_test.py', () => {
  const results = new Map(
    parseCsvRecords(readFileSync(path.join(REAL_DIR, 'results.csv'), 'utf8')).map((row) => [
      (row.file ?? '').replace(/\.json$/, ''),
      (row.brands ?? '').split('; ').filter((name) => name !== ''),
    ]),
  );
  const matchers = new Map(
    [...categoryBrands()].map(([category, brands]) => [category, new AliasMatcher(brands)]),
  );
  const answers = storedAnswers();
  const ours = new Map(
    answers.map((answer) => [
      answer.id,
      matchers
        .get(answer.category)
        ?.match(answer.parsed.markdown, { on: answer.parsed.captured_at?.slice(0, 10) ?? null })
        .mentions.map((mention) => mention.brandId) ?? [],
    ]),
  );

  // run_test.py scanned the raw markdown; we skip link targets, bare addresses, citation chips and
  // images (F3-13): a brand named only there names a source, not the brand.
  const ONLY_IN_LINKS: ReadonlyArray<readonly [string, string]> = [
    ['B01_gemini_r1', 'Salesforce'],
    ['B03_chatgpt_r3', 'monday CRM'], // only in an image's alt text
    ['B07_ai_mode_r2', 'Salesforce'],
    ['B07_ai_overview_r2', 'Salesforce'],
    ['B07_ai_overview_r3', 'Salesforce'],
    ['B07_gemini_r3', 'Pipedrive'],
    ['C01_chatgpt_r1', 'Foxtale'],
    ['C01_chatgpt_r3', 'Foxtale'],
    ['C05_gemini_r3', 'Cetaphil'],
    ['C07_chatgpt_r1', 'Foxtale'],
    ['C10_chatgpt_r1', 'Foxtale'],
  ];
  // run_test.py folds no accents: "Lakmē" (a macron) in an AI Overview product card is not "Lakmé".
  const ACCENT_FOLDED: ReadonlyArray<readonly [string, string]> = [['C07_ai_overview_r3', 'Lakme']];
  // The first mention in run_test.py's order was inside a link target, earlier than the first
  // mention a reader sees.
  const ORDER_FROM_LINKS = [
    'B01_ai_mode_r2',
    'B03_gemini_r1',
    'B06_ai_mode_r1',
    'B06_ai_mode_r2',
    'B06_ai_mode_r3',
    'B07_ai_overview_r1',
    'B09_chatgpt_r1',
    'B10_gemini_r1',
    'B10_gemini_r2',
  ];

  it('reads all 360', () => {
    expect(answers).toHaveLength(360);
  });

  it('finds the same brands in 339 answers and the same set, in reading order, in 9 more', () => {
    const differing = answers.filter(
      (a) => (ours.get(a.id) ?? []).join('|') !== (results.get(a.id) ?? []).join('|'),
    );
    expect(answers.length - differing.length).toBe(339);
    const orderOnly = differing
      .filter((a) => {
        const mine = [...(ours.get(a.id) ?? [])].sort();
        const theirs = [...(results.get(a.id) ?? [])].sort();
        return mine.join('|') === theirs.join('|');
      })
      .map((a) => a.id);
    expect(orderOnly).toEqual(ORDER_FROM_LINKS);
  });

  it('differs otherwise only where a brand is named in a link alone, or with a folded accent', () => {
    const missing: Array<readonly [string, string]> = [];
    const extra: Array<readonly [string, string]> = [];
    for (const answer of answers) {
      const mine = ours.get(answer.id) ?? [];
      const theirs = results.get(answer.id) ?? [];
      for (const name of theirs) if (!mine.includes(name)) missing.push([answer.id, name]);
      for (const name of mine) if (!theirs.includes(name)) extra.push([answer.id, name]);
    }
    expect(missing).toEqual(ONLY_IN_LINKS);
    expect(extra).toEqual(ACCENT_FOLDED);
  });
});
