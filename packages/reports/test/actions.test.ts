import { fixEvidence, type FixEvidence, type MetricAnswer, type WatchedAnswer } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { beforeAfterLines, doneIn, reportActions } from '../src/actions';
import { EVENTS_SHOWN, reportEvents } from '../src/events';
import { fix, NOVEMBER } from './world';

// F6-03, F6-13 and F6-16: what was done for the client, and what moved on its questions afterwards.

const MADE = new Date('2026-12-01T01:30:00Z');
const evidence = (over: Partial<FixEvidence>): FixEvidence => ({
  before: { mentions: 0, runs: 0, weeks: 0 },
  after: { mentions: 0, runs: 0, weeks: 0 },
  delta: null,
  z: null,
  z_eff: null,
  deff: 2.2,
  verdict: 'too_early_to_tell',
  left_out: 0,
  ...over,
});

const LISTING = fix({
  title: 'Get listed on “Top 10 CRM tools for Indian SMEs”.',
  done_at: '2026-10-14T09:00:00Z',
  questions: 6,
  evidence: evidence({
    before: { mentions: 17, runs: 288, weeks: 4 },
    after: { mentions: 49, runs: 288, weeks: 4 },
    delta: 49 / 288 - 17 / 288,
    verdict: 'real_change',
  }),
});
const FAQ = fix({
  title: 'Add FAQ schema to the pricing page',
  done_at: '2026-11-10T09:00:00Z',
  questions: 3,
  evidence: evidence({
    before: { mentions: 22, runs: 144, weeks: 4 },
    after: { mentions: 6, runs: 36, weeks: 1 },
    delta: 6 / 36 - 22 / 144,
  }),
});

describe('before and after (F6-13, F6-16)', () => {
  it('shows section 5’s two rows', () => {
    expect(beforeAfterLines([FAQ, LISTING], NOVEMBER, MADE)).toEqual([
      {
        title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
        done: '14 Oct',
        questions: 6,
        before: '17 of 288 runs (5.9%)',
        after: '49 of 288 runs (17.0%)',
        verdict: 'real_change',
        pill: { text: 'Real change', tone: 'better' },
        shares: { before: '5.9%', after: '17.0%' },
      },
      {
        title: 'Add FAQ schema to the pricing page',
        done: '10 Nov',
        questions: 3,
        before: '22 of 144 runs (15.3%)',
        after: 'Measuring until 20 Dec',
        verdict: 'too_early_to_tell',
        pill: { text: 'Too early to tell', tone: 'none' },
        shares: null,
      },
    ]);
  });

  it('takes its verdict from the metric layer (SP-34)', () => {
    const at = (day: string) => new Date(`${day}T09:00:00Z`);
    const runs = (days: readonly string[], named: number): WatchedAnswer[] =>
      days.flatMap((day, week) =>
        Array.from({ length: 72 }, (_, index): WatchedAnswer => {
          const answer: MetricAnswer = {
            prompt_id: `p${index % 6}`,
            engine: 'chatgpt',
            run: (index % 3) + 1,
            status: 'ok',
            extraction: 'complete',
            model_label: null,
            citations: [],
            brands:
              week * 72 + index < named
                ? [{ key: 'c', brand_id: 'c', name: 'Corvana', role: 'client', position: 1, sentiment: null }]
                : [],
          };
          return { at: at(day), branded: false, version: answer.prompt_id, answer };
        }),
      );
    const measured = fixEvidence({
      done: at('2026-10-14'),
      targets: Array.from({ length: 6 }, (_, index) => ({ prompt_id: `p${index}`, engines: null })),
      answers: [
        ...runs(['2026-09-17', '2026-09-24', '2026-10-01', '2026-10-08'], 17),
        ...runs(['2026-10-29', '2026-11-05', '2026-11-12', '2026-11-19'], 49),
      ],
      clientKey: 'c',
    });
    expect(measured).toMatchObject({ verdict: 'real_change', after: { runs: 288, weeks: 4 } });
    const [line] = beforeAfterLines([{ ...LISTING, evidence: measured }], NOVEMBER, MADE);
    expect(line).toMatchObject({ before: '17 of 288 runs (5.9%)', after: '49 of 288 runs (17.0%)' });
  });

  it('says a fall is one, and that a small move is none', () => {
    const row = (over: Partial<FixEvidence>) =>
      beforeAfterLines(
        [{ ...LISTING, evidence: evidence({ ...LISTING.evidence, ...over }) }],
        NOVEMBER,
        MADE,
      )[0]!;
    expect(row({ delta: -0.1 }).pill).toEqual({ text: 'Real change', tone: 'worse' });
    expect(row({ verdict: 'within_normal_swing' }).pill).toEqual({
      text: 'Within normal swing',
      tone: 'swing',
    });
  });

  it('gives no verdict when the weeks are over and too few answers came back', () => {
    const over = { ...FAQ, done_at: '2026-10-05T09:00:00Z' };
    expect(beforeAfterLines([over], NOVEMBER, MADE)[0]).toMatchObject({
      after: '6 of 36 runs (16.7%)',
      pill: { text: 'No verdict' },
      shares: null,
    });
  });

  it('leaves out what was measured long before the month, and what has no questions or comes later', () => {
    const rows = beforeAfterLines(
      [
        { ...LISTING, done_at: '2026-08-10T09:00:00Z' },
        { ...LISTING, done_at: '2026-12-01T09:00:00Z' },
        { ...LISTING, questions: 0 },
        { ...LISTING, evidence: null },
      ],
      NOVEMBER,
      MADE,
    );
    expect(rows).toEqual([]);
  });

  it('never says that an action did it (F6-16)', () => {
    const words = JSON.stringify(beforeAfterLines([LISTING, FAQ], NOVEMBER, MADE));
    expect(words).not.toMatch(/because|thanks to|caused|led to|result/i);
  });
});

describe('actions completed (F6-03)', () => {
  const fixes = [
    LISTING,
    FAQ,
    fix({ title: 'Remove the old price', done_at: '2026-11-03T09:00:00Z', questions: 0, owner: null }),
    fix({
      title: 'Let the bot in',
      done_at: '2026-11-16T09:00:00Z',
      status: 'won',
      won_at: '2026-11-20T09:00:00Z',
    }),
    fix({ title: 'Write a comparison page', status: 'todo', done_at: null, due_on: '2027-01-10' }),
    fix({
      title: 'Get listed on “PipeLoop alternatives”',
      status: 'in_progress',
      done_at: null,
      due_on: '2026-12-20',
    }),
    fix({ title: 'Ask for reviews', status: 'todo', done_at: null }),
  ];

  it('lists the month’s own, with owner, date and where each stands', () => {
    expect(reportActions(fixes, NOVEMBER, MADE)).toEqual({
      done: 3,
      won: 1,
      lines: [
        { title: 'Remove the old price', owner: null, done: '3 Nov', status: 'done', note: null },
        {
          title: 'Add FAQ schema to the pricing page',
          owner: 'Agency',
          done: '10 Nov',
          status: 'measuring',
          note: 'Until 20 Dec',
        },
        { title: 'Let the bot in', owner: 'Agency', done: '16 Nov', status: 'won', note: 'Confirmed 20 Nov' },
      ],
      more: 0,
      next: [
        'Get listed on “PipeLoop alternatives” (in progress, due 20 Dec)',
        'Write a comparison page (to do, due 10 Jan 2027)',
      ],
    });
  });

  it('counts an action done earlier and won this month as won, not as done', () => {
    const won = { ...LISTING, status: 'won' as const, won_at: '2026-11-21T09:00:00Z' };
    expect(reportActions([won], NOVEMBER, MADE)).toMatchObject({
      done: 0,
      won: 1,
      lines: [{ done: '14 Oct', status: 'won', note: 'Confirmed 21 Nov' }],
    });
  });

  it('says how many it does not list', () => {
    const many = Array.from({ length: 11 }, (_, i) => fix({ title: `Action ${i}`, questions: 0 }));
    const { lines, more, done } = reportActions(many, NOVEMBER, MADE);
    expect([lines.length, more, done]).toEqual([8, 3, 11]);
  });

  it('counts by the day an action was finished, in UTC', () => {
    expect(doneIn([fix({ done_at: '2026-10-31T23:59:59Z' })], NOVEMBER)).toBe(0);
    expect(doneIn([fix({ done_at: '2026-11-01T00:00:00Z' })], NOVEMBER)).toBe(1);
    expect(doneIn([fix({ done_at: '2026-12-01T00:00:00Z' })], NOVEMBER)).toBe(0);
  });
});

describe('“What changed”', () => {
  const trend = {
    trend: {
      weeks: [{ on: '2026-09-17', value: 0.1, low: null, high: null, text: '', range: null }],
      from: NOVEMBER.from,
      to: '2026-11-26',
      period: 'November',
      band: '',
      label: '',
    },
    days: new Map([['2026-09-14', '2026-09-17']]),
    gaps: [{ week: '2026-10-19', reason: 'Not checked' }],
    resampled: false,
  };
  const events = (fixes: readonly ReturnType<typeof fix>[]) =>
    reportEvents(
      { rows: [], questions: [], fixes, client: { id: 'c', short: 'Corvana' }, period: NOVEMBER },
      trend,
    );

  it('letters events in the order of their days', () => {
    expect(events([FAQ, LISTING]).map(({ letter, day }) => [letter, day])).toEqual([
      ['A', '14 Oct'],
      ['B', '19 Oct'],
      ['C', '10 Nov'],
    ]);
  });

  it('keeps what explains the line when there are too many, then the month’s own', () => {
    const many = [
      ...Array.from({ length: 6 }, (_, i) =>
        fix({ title: `Old ${i}`, done_at: `2026-10-0${i + 1}T09:00:00Z` }),
      ),
      ...Array.from({ length: 6 }, (_, i) =>
        fix({ title: `New ${i}`, done_at: `2026-11-0${i + 1}T09:00:00Z` }),
      ),
    ];
    const shown = events(many);
    expect(shown).toHaveLength(EVENTS_SHOWN);
    expect(shown.filter(({ text }) => text.includes('New'))).toHaveLength(6);
    expect(shown.some(({ text }) => text.startsWith('Not checked this week'))).toBe(true);
    expect(shown.map(({ letter }) => letter).join('')).toBe('ABCDEFGH');
  });

  it('leaves out what lies before the first week drawn or after the period', () => {
    expect(
      events([fix({ done_at: '2026-09-16T09:00:00Z' }), fix({ done_at: '2026-12-01T00:30:00Z' })]).map(
        ({ day }) => day,
      ),
    ).toEqual(['19 Oct']);
  });

  it('writes a title without the full stop somebody put after it', () => {
    expect(events([LISTING])[0]?.text).toBe(
      'Action done: Get listed on “Top 10 CRM tools for Indian SMEs”. It targets 6 tracked questions.',
    );
  });
});
