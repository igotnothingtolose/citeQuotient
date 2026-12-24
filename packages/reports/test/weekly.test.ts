import { DEFAULT_NOISE, HEADLINE, metricAnswerOf, scopeRow, tileView, type TileMetric } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { buildWeeklyReport, type WeeklyInput, type WeeklyReport } from '../src';
import {
  BRISKLY,
  CORVANA,
  fix,
  PIPELOOP,
  questions,
  thursdays,
  weekOf,
  world,
  type RunAt,
  type Said,
} from './world';

// Step 13 section 4.2: the one-screen summary of a week, the overview's own tiles (SP-34).

const made = (input: WeeklyInput): WeeklyReport => {
  const built = buildWeeklyReport(input);
  if ('failure' in built) throw new Error(built.failure);
  return built.report;
};

const ASKED = [...questions(25), { id: 'b1', text: 'Corvana vs PipeLoop', branded: true }];
const AUTUMN = thursdays('2026-09-17', '2026-11-26');

/** Named on 5 of 25 questions, and on 12 in the last week of November; always beside PipeLoop. */
const say = ({ question, index, day }: RunAt): Said => {
  if (question.branded) return { place: 1 };
  return {
    ...(index < (day < '2026-11-26' ? 5 : 12) ? { place: 2, cites: ['https://corvana.com/'] } : {}),
    rivals: [PIPELOOP],
  };
};
const MADE = world(ASKED, AUTUMN, say);
const REPORT = made(weekOf(MADE, { liveView: '/live/northlight/abc' }));
const tile = (report: WeeklyReport, metric: TileMetric) =>
  report.metrics.find((line) => line.metric === metric)!;

describe('a week’s summary', () => {
  it('says which week and when it was checked', () => {
    expect(REPORT).toMatchObject({
      kind: 'weekly',
      title: 'Weekly summary · week of 23 Nov',
      eyebrow: 'Weekly summary · 23 to 29 Nov 2026',
      headline: 'Mention rate rose to 48.0%, a real change',
      subline:
        'Corvana CRM · 25 questions that don’t name Corvana · 4 engines × 3 runs · checked Thursday, 26 November 2026',
      asked: '25 questions that don’t name Corvana, on 4 engines, 3 runs each',
      periods: { now: 'This week', before: 'Last week' },
      liveView: '/live/northlight/abc',
      evidence: [],
    });
  });

  it('shows the tiles exactly as the overview does', () => {
    for (const metric of ['mention_rate', 'share_of_voice', 'average_position', 'citation_rate'] as const) {
      const row = (week: string) => scopeRow(MADE.rows, HEADLINE, week, metric, CORVANA);
      const view = tileView(metric, row('2026-11-23'), row('2026-11-16'), 'Corvana');
      expect(tile(REPORT, metric)).toMatchObject({
        label: view.label,
        now: { text: view.value, range: view.range },
        before: { text: view.lastWeek },
        change: view.change,
        pill: view.pill,
        basis: view.basis,
      });
    }
    expect(tile(REPORT, 'mention_rate').now.text).toBe('48.0%');
    expect(tile(REPORT, 'mention_rate').before?.text).toBe('20.0%');
  });

  it('counts what was won and lost since last week, and the actions done in it', () => {
    const report = made(
      weekOf(MADE, {
        fixes: [
          fix({ done_at: '2026-11-25T10:00:00Z' }),
          fix({ done_at: '2026-11-22T23:59:00Z', title: 'Done the Sunday before' }),
          fix({ status: 'todo', done_at: null, title: 'Still to do' }),
        ],
      }),
    );
    // 7 questions went from no run to all three, on 4 engines.
    expect(report.counts).toEqual({ won: 28, lost: 0, done: 1 });
    expect(report.events.map((event) => event.text)).toEqual([
      'Action done: Done the Sunday before. It targets 3 tracked questions.',
      'Action done: Get listed on “Top 10 CRM tools”. It targets 3 tracked questions.',
    ]);
  });

  it('writes its summary from its own numbers', () => {
    expect(REPORT.summary).toEqual({
      by: 'template',
      instead: 'no_model',
      sentences: [
        'Corvana’s share of voice rose from 16.7% last week to 32.4% this week, a real change.',
        'Its mention rate rose from 20.0% last week to 48.0% this week, a real change.',
        'Corvana won 28 question-engine pairs and lost 0.',
      ],
    });
  });

  it('holds only the news since last week: older events are in the summaries before it', () => {
    const report = made(
      weekOf(MADE, {
        fixes: [
          fix({ done_at: '2026-10-14T10:00:00Z' }),
          fix({ done_at: '2026-11-16T10:00:00Z', title: 'New' }),
        ],
      }),
    );
    expect(report.events.map(({ letter, day }) => [letter, day])).toEqual([['A', '16 Nov']]);
  });
});

describe('a week with less to say', () => {
  it('is a baseline when it is the first (F6-14)', () => {
    const report = made(weekOf(world(ASKED, ['2026-11-26'], say)));
    expect(report).toMatchObject({
      baseline: true,
      headline: 'Baseline: Corvana named in 48.0% of answers',
      counts: { won: null, lost: null, done: 0 },
    });
    for (const line of report.metrics)
      expect(line).toMatchObject({ before: null, change: null, verdict: null, pill: null });
  });

  it('gives a clear move no verdict while normal swing is still being measured (S06-05)', () => {
    const report = made(weekOf(world(ASKED, AUTUMN, say, DEFAULT_NOISE)));
    expect(report.headline).toBe('Mention rate was 48.0% this week, against 20.0% last week');
    expect(tile(report, 'mention_rate')).toMatchObject({
      change: '+28.0 points',
      verdict: 'baseline',
      pill: { text: 'Baseline', tone: 'none' },
    });
    expect(report.summary.sentences.slice(0, 2)).toEqual([
      'Corvana’s share of voice was 32.4% this week against 16.7% last week, with no verdict yet.',
      'Its mention rate was 48.0% this week against 20.0% last week, with no verdict yet.',
    ]);
  });

  it('has no change label after a week that was missed (F6-14)', () => {
    const missed = world(
      ASKED,
      AUTUMN.filter((day) => day !== '2026-11-19'),
      say,
    );
    const report = made(weekOf(missed));
    expect(report.baseline).toBe(false);
    expect(report.headline).toBe('No verdict this week: there is too little to compare');
    for (const line of report.metrics)
      expect(line).toMatchObject({ before: { text: 'Not checked' }, change: null, verdict: null });
    expect(report.counts).toEqual({ won: null, lost: null, done: 0 });
    expect(report.summary.sentences).toEqual([
      'Corvana’s share of voice was 32.4% this week.',
      'Its mention rate was 48.0% this week.',
      'No question could be compared with last week.',
    ]);
    expect(report.events).toEqual([
      expect.objectContaining({ day: '19 Nov', text: expect.stringContaining('has a gap') as string }),
    ]);
  });

  it('says so when nothing moved', () => {
    const steady = made(weekOf(world(ASKED, AUTUMN, (at) => say({ ...at, day: '2026-09-17' }))));
    expect(steady.headline).toBe('No real changes this week; every metric is within normal swing');
    expect(steady.counts).toMatchObject({ won: 0, lost: 0 });
    expect(steady.summary.sentences.at(-1)).toBe('Corvana neither won nor lost a question on any engine.');
  });

  it('says what is not checked when nothing was asked this week', () => {
    const before = world(ASKED, AUTUMN.slice(0, -1), say);
    expect(buildWeeklyReport(weekOf(before))).toEqual({ failure: 'no_answers' });
  });

  it('names no tile a number when the answers did not come back (SP-35)', () => {
    const silent = world(ASKED, AUTUMN, (at) =>
      at.day === '2026-11-26' && !at.question.branded ? { missing: true } : say(at),
    );
    const built = buildWeeklyReport(weekOf(silent));
    if ('failure' in built) return expect(built.failure).toBe('no_answers');
    expect(built.report.headline).toBe('Too few answers this week for a number');
    expect(tile(built.report, 'mention_rate').now).toMatchObject({ value: null, range: null });
  });
});

describe('the world of these tests', () => {
  it('says what it was told to', () => {
    // The helper itself: a client in second place after PipeLoop, and a rival alone in first.
    const [check] = world(questions(1), ['2026-11-26'], () => ({
      place: 2,
      rivals: [PIPELOOP, BRISKLY],
    })).checks;
    const answer = metricAnswerOf(check!.answers[0]!);
    expect(answer.brands.map((brand) => [brand.name, brand.position])).toEqual([
      ['PipeLoop', 1],
      ['Corvana', 2],
      ['Briskly', 3],
    ]);
  });
});
