import { numberValue, type DoubtfulName, type MetricRow, type NewBrandCount } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { brandChoices, queueView } from '../../lib/tracking/new-brands';
import { NOT_COUNTED, mergeWords, type BrandChoice } from '../../lib/tracking/queue-words';
import type { BrandAlias, TrackedBrand } from '../../lib/workspaces/aliases';
import type { IgnoredItem } from '../../lib/workspaces/queue';
import { CORVANA, LAST_WEEK, PIPELOOP, WEEK, row, state } from './rows';

/*
 * What the new-brand queue says about each name (step 11 section 4.4; F4-07, F4-08, F4-11, F4-12):
 * what it probably is, why, and what is left out because it is decided. The counts themselves are the
 * metric layer's and tested there; section 5's queue is checked on the page in competitor-pages.test.tsx.
 */

const DESK = '0c0c0c0c-0000-4000-8000-000000000009';
const KESTREL = '0c0c0c0c-0000-4000-8000-000000000008';

const alias = (name: string): BrandAlias => ({
  id: `alias ${name}`,
  alias: name,
  match_case: false,
  context_words: [],
  script: 'latin',
});
const brand = (
  id: string,
  name: string,
  role: TrackedBrand['role'],
  extra: Partial<TrackedBrand> = {},
): TrackedBrand => ({ id, name, role, parent_brand_id: null, source: 'user', aliases: [], ...extra });

const brands: readonly TrackedBrand[] = [
  brand(CORVANA, 'Corvana', 'client'),
  brand(DESK, 'Corvana Desk', 'client', { parent_brand_id: CORVANA }),
  brand(KESTREL, 'Kestrel Sales', 'rival'),
  brand(PIPELOOP, 'PipeLoop', 'rival', { aliases: [alias('Pipe Loop'), alias('Loop Sales Suite')] }),
];

const named = (name: string, answers: number, prompts: number, extra: Partial<NewBrandCount> = {}) => ({
  key: name.toLowerCase(),
  name,
  answers,
  prompts,
  seen_by: ['llm'] as NewBrandCount['seen_by'],
  counts_for: null,
  site: null,
  queued: true,
  ...extra,
});
const week = (
  names: readonly NewBrandCount[],
  { at = WEEK, valid = 294, doubtful = [] as readonly DoubtfulName[] } = {},
): MetricRow =>
  row(
    'new_brands',
    { ...numberValue({ value: names.length }), runs: 3, n_valid: valid, n_requested: valid },
    {
      week: at,
      brand_id: null,
      detail: { names, doubtful },
    },
  );
const view = (rows: readonly MetricRow[], extra: { asked?: string; ignored?: readonly IgnoredItem[] } = {}) =>
  queueView({ rows, week: WEEK, brands, ignored: [], ...extra });
const only = (count: NewBrandCount, ...earlier: MetricRow[]) => view([week([count]), ...earlier]).lines[0]!;

describe('what a name probably is', () => {
  it('is a brand nobody tracks, when nothing says otherwise', () => {
    expect(only(named('Ledgerly', 16, 6))).toEqual({
      key: 'ledgerly',
      name: 'Ledgerly',
      count: 16,
      answers: '16 (5.4%)',
      prompts: '6',
      why: 'Named in 6 prompts this week.',
      suggestion: { action: 'rival', text: 'Add as rival', brandId: null },
      countsFor: null,
      site: null,
      below: false,
    });
  });

  it('is the tracked brand whose name is part of it, which its answers count for already', () => {
    expect(only(named('PipeLoop CRM', 12, 4, { counts_for: PIPELOOP }))).toMatchObject({
      why: 'Contains PipeLoop’s name, so its answers count for it today.',
      suggestion: { action: 'merge', text: 'Merge into PipeLoop', brandId: PIPELOOP },
      countsFor: PIPELOOP,
    });
  });

  it('is the tracked brand whose website goes by that name', () => {
    const site = { site: 'getpipeline.com', kind: 'rival' as const, brand_id: PIPELOOP };
    expect(only(named('GetPipeline', 9, 4, { site }))).toMatchObject({
      why: 'getpipeline.com is PipeLoop’s website.',
      suggestion: { action: 'merge', brandId: PIPELOOP },
      // Not a website to give a new rival: it has an owner.
      site: null,
    });
  });

  it('reads like a tracked name written another way, or cut short', () => {
    for (const name of ['Pipe-Loop', 'PIPELOOP.', 'loopsalessuite'])
      expect(only(named(name, 9, 4)), name).toMatchObject({
        why: 'Reads like PipeLoop.',
        suggestion: { action: 'merge', brandId: PIPELOOP },
      });
    expect(only(named('Kestrel', 9, 4))).toMatchObject({
      why: 'Reads like Kestrel Sales.',
      suggestion: { action: 'merge', brandId: KESTREL },
    });
    // The start of an alias ("Pipe" of "Pipe Loop") or a later word says too little.
    for (const name of ['Pipe', 'Loop', 'Sales', 'Kest', 'Pi'])
      expect(only(named(name, 9, 4)).suggestion.action, name).toBe('rival');
  });

  it('is a publisher when the answers cite a site by its name that is one (F4-08)', () => {
    const kinds = {
      review_site: 'review site',
      news: 'news site',
      directory: 'directory',
      marketplace: 'marketplace',
      community: 'community site',
    } as const;
    for (const [kind, words] of Object.entries(kinds)) {
      const site = { site: 'saasreviewhub.com', kind: kind as keyof typeof kinds, brand_id: null };
      expect(only(named('SaaSReviewHub', 9, 7, { site }))).toMatchObject({
        why: `The answers also cite saasreviewhub.com, a ${words}.`,
        suggestion: { action: 'ignore', text: `Ignore: ${words}`, brandId: null },
        site: null,
      });
    }
  });

  it('has a website to start from when the answers cite one nobody has labelled', () => {
    const site = { site: 'ledgerly.com', kind: 'other' as const, brand_id: null };
    expect(only(named('Ledgerly', 16, 6, { site }))).toMatchObject({
      suggestion: { action: 'rival' },
      site: 'ledgerly.com',
    });
  });
});

describe('why it is worth a look', () => {
  const before = (at: string, answers: number, valid = 200) =>
    week(answers ? [named('Ledgerly', answers, 1)] : [], { at, valid });

  it('says that a name is new, by the weeks that counted names (F7-03 asks for four)', () => {
    const quiet = ['2026-11-02', '2026-11-09', '2026-11-16', LAST_WEEK].map((at) => before(at, 0));
    expect(only(named('Ledgerly', 16, 6), ...quiet).why).toBe(
      'Under 1% of answers in each of the previous 4 weeks.',
    );
    expect(only(named('Ledgerly', 16, 6), before(LAST_WEEK, 0)).why).toBe(
      'Under 1% of answers the week before.',
    );
  });

  it('says how much it was named the week before when it is not new', () => {
    expect(only(named('Ledgerly', 16, 6), before(LAST_WEEK, 10)).why).toBe(
      '5.0% of answers the week before.',
    );
    // New last week, quiet before: last week decides.
    expect(only(named('Ledgerly', 16, 6), before('2026-11-16', 10), before(LAST_WEEK, 1)).why).toBe(
      'Under 1% of answers the week before.',
    );
  });

  it('says nothing about weeks nobody counted, as when the project was paused (SP-35)', () => {
    // Counted three weeks ago, not since: that is not "the week before".
    expect(only(named('Ledgerly', 16, 6), before('2026-11-09', 0)).why).toBe('Named in 6 prompts this week.');
    // Two quiet weeks, then a gap: only the weeks right before this one are spoken for.
    const quiet = ['2026-11-02', '2026-11-16', LAST_WEEK].map((at) => before(at, 0));
    expect(only(named('Ledgerly', 16, 6), ...quiet).why).toBe(
      'Under 1% of answers in each of the previous 2 weeks.',
    );
  });

  it('checks a name against ChatGPT’s own brand list (F4-11)', () => {
    expect(only(named('Ledgerly', 16, 6, { seen_by: ['chatgpt', 'llm'] })).why).toBe(
      'Named in 6 prompts this week. ChatGPT’s own brand list has it too.',
    );
    expect(only(named('Sales Tools', 9, 4, { seen_by: ['chatgpt'] })).why).toBe(
      'Named in 4 prompts this week. Only ChatGPT’s own brand list has it, so check that it is a brand.',
    );
  });
});

describe('what is left to decide', () => {
  it('keeps the metric layer’s order, and leaves out names under the bar', () => {
    const rows = [
      week([named('Ledgerly', 16, 6), named('Moonmist', 4, 2, { queued: false }), named('Zentrail', 3, 3)]),
    ];
    expect(view(rows).lines.map((line) => line.name)).toEqual(['Ledgerly', 'Zentrail']);
  });

  it('leaves out a name decided on since the week was counted', () => {
    const rows = [week([named('Ledgerly', 16, 6), named('pipe loop', 12, 4), named('SaaSReviewHub', 9, 7)])];
    const ignored: IgnoredItem[] = [{ id: 'i1', name: 'saasreviewhub', reason: 'not_a_brand' }];
    expect(view(rows, { ignored }).lines.map((line) => line.name)).toEqual(['Ledgerly']);
  });

  it('lists no ignored name that a brand goes by now, since it counts for that brand (S11-09)', () => {
    const ignored: IgnoredItem[] = [
      { id: 'i1', name: 'pipe loop', reason: 'not_a_brand' },
      { id: 'i2', name: 'SaaSReviewHub', reason: 'not_a_brand' },
    ];
    expect(view([week([])], { ignored }).ignored.map((item) => item.name)).toEqual(['SaaSReviewHub']);
  });

  it('tells a week nobody counted from one with nothing to decide (SP-35)', () => {
    expect(view([])).toMatchObject({ valid: null, lines: [] });
    expect(view([week([], { at: LAST_WEEK })])).toMatchObject({ valid: null, lines: [] });
    expect(view([week([])])).toMatchObject({ valid: 294, lines: [] });
    const unread = row('new_brands', state('not_checked'), { brand_id: null, detail: { names: [] } });
    expect(view([unread])).toMatchObject({ valid: 0, lines: [] });
  });

  it('lists matches too doubtful to count, with why, and where their rules are (section 4.6)', () => {
    const doubtful: DoubtfulName[] = [
      { key: 'loop', name: 'Loop', reason: 'no_context_word', brand_ids: [PIPELOOP], answers: 5, prompts: 3 },
      {
        key: 'desk',
        name: 'Desk',
        reason: 'shared_alias',
        brand_ids: [CORVANA, PIPELOOP],
        answers: 1,
        prompts: 1,
      },
      // The brand it might have been is not tracked any more.
      { key: 'zen', name: 'Zen', reason: 'no_context_word', brand_ids: ['gone'], answers: 2, prompts: 2 },
    ];
    expect(view([week([], { doubtful })]).doubtful).toEqual([
      {
        key: 'no_context_word loop',
        name: 'Loop',
        text: 'in 5 answers across 3 prompts without one of its context words nearby, so not counted for PipeLoop.',
        card: 'rivals',
      },
      {
        key: 'shared_alias desk',
        name: 'Desk',
        text: 'in 1 answer across 1 prompt. Corvana and PipeLoop both go by it, so it counts for neither.',
        card: 'aliases',
      },
    ]);
  });
});

describe('a name an evidence card asks about (S09-05)', () => {
  const rows = [week([named('Ledgerly', 16, 6), named('Moonmist', 4, 2, { queued: false })])];

  it('is pointed at in the queue', () => {
    expect(view(rows, { asked: 'LEDGERLY' })).toMatchObject({ focus: 'ledgerly', settled: null });
  });

  it('can be decided on below the bar too, with the count the week kept of it', () => {
    const { lines, focus } = view(rows, { asked: 'Moonmist' });
    expect(focus).toBe('moonmist');
    expect(lines.map((line) => line.name)).toEqual(['Moonmist', 'Ledgerly']);
    expect(lines[0]).toMatchObject({
      answers: '4 (1.4%)',
      prompts: '2',
      why: 'Below the queue’s bar of 2% of valid answers or 3 prompts, so it was not queued.',
      below: true,
    });
  });

  it('is said to be rare when the week kept no count, never zero (SP-35)', () => {
    expect(view(rows, { asked: 'Pipe-Loop' }).lines[0]).toMatchObject({
      name: 'Pipe-Loop',
      count: null,
      answers: 'Under 1%',
      prompts: 'Under 3',
      why: 'Below the queue’s bar of 2% of valid answers or 3 prompts, so it was not queued. Reads like PipeLoop.',
      suggestion: { action: 'merge', brandId: PIPELOOP },
    });
    // A week whose names nobody counted says so instead.
    expect(view([], { asked: 'Zentrail' }).lines[0]).toMatchObject({
      answers: NOT_COUNTED,
      prompts: NOT_COUNTED,
      why: 'The names of this week are not counted yet.',
    });
  });

  it('is said to be settled when it is tracked or ignored by now', () => {
    expect(view(rows, { asked: 'pipeloop' })).toMatchObject({
      focus: null,
      settled: 'This project already tracks PipeLoop, so there is nothing to decide.',
    });
    expect(view(rows, { asked: 'Pipe Loop' }).settled).toBe(
      '“Pipe Loop” already counts as PipeLoop, so there is nothing to decide.',
    );
    const ignored: IgnoredItem[] = [{ id: 'i1', name: 'Zentrail', reason: 'not_tracked' }];
    expect(view(rows, { asked: 'Zentrail', ignored })).toMatchObject({
      focus: null,
      settled:
        '“Zentrail” is on this project’s ignore list, so it is not queued. Put it back below to decide again.',
      lines: [{ name: 'Ledgerly' }],
    });
  });
});

describe('merging', () => {
  const choices = brandChoices(brands);
  const choice = (name: string): BrandChoice => choices.find((each) => each.name === name)!;
  const words = (count: number | null, into: string, apart = false, countsFor: string | null = null) =>
    mergeWords({ name: 'Loopline', count, countsFor }, choice(into), apart);

  it('offers the client first, then rivals, each with its products', () => {
    expect(choices.map((each) => [each.label, each.product])).toEqual([
      ['Corvana (client)', false],
      ['Corvana Desk (product of Corvana)', true],
      ['Kestrel Sales', false],
      ['PipeLoop', false],
    ]);
  });

  it('says what merging does before a brand is picked', () => {
    const line = { name: 'Loopline', count: 12, countsFor: null };
    expect(mergeWords(line, null, false)).toBe(
      'Merging makes “Loopline” an alias, so its 12 answers count for the brand you pick, in past checks too.',
    );
  });

  it('says what becoming an alias does, before anyone does it', () => {
    expect(words(12, 'PipeLoop')).toBe(
      '“Loopline” becomes an alias, so its 12 answers count for PipeLoop, in past checks too.',
    );
    expect(words(1, 'PipeLoop')).toContain('so its 1 answer counts for PipeLoop');
    expect(words(null, 'PipeLoop')).toContain('so its answers count for PipeLoop');
    // The client's names decide which prompts are branded (F2-03).
    expect(words(12, 'Corvana')).toBe(
      '“Loopline” becomes an alias, so its 12 answers count for Corvana, in past checks too. Prompts that contain it are branded from their next check.',
    );
  });

  it('says so when its answers count for that brand already', () => {
    expect(words(12, 'PipeLoop', false, PIPELOOP)).toBe(
      'Its 12 answers count for PipeLoop already, because PipeLoop’s name is part of it. Merging keeps it so and takes it off this list.',
    );
  });

  it('says what keeping a product apart does (section 4.5)', () => {
    expect(words(12, 'PipeLoop', true)).toBe(
      'Loopline becomes a brand of its own, listed under PipeLoop. Its 12 answers count for Loopline, in past checks too.',
    );
    expect(words(12, 'PipeLoop', true, PIPELOOP)).toBe(
      'Loopline becomes a brand of its own, listed under PipeLoop. An answer that names only Loopline stops counting for PipeLoop, in past checks too.',
    );
    expect(words(12, 'Corvana', true)).toContain(
      'Prompts that contain it are branded from their next check.',
    );
  });
});
