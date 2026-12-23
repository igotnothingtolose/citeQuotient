import {
  numberValue,
  stateValue,
  withVerdict,
  type MetricValue,
  type TileMetric,
  type Verdict,
} from '@cq/core';
import { describe, expect, it } from 'vitest';
import { periodWords } from '../src';
import { monthlyHeadline, weeklyHeadline, type HeadlineValue } from '../src/headline';
import { LAST_WEEK_OF_NOVEMBER, NOVEMBER } from './world';

// F6-03 and DR-02: the headline says "rose" or "fell" only for a real change.

const month = periodWords(NOVEMBER, false);
const week = periodWords(LAST_WEEK_OF_NOVEMBER, false);

const number = (value: number, verdict?: Verdict): MetricValue => {
  const made = numberValue({ value });
  return verdict ? withVerdict(made, verdict) : made;
};
const line = (metric: TileMetric, now: number, before: number | null, verdict?: Verdict): HeadlineValue => ({
  metric,
  now: number(now, verdict),
  before: before === null ? null : number(before),
});

describe('a month’s headline', () => {
  const of = (...values: HeadlineValue[]) => monthlyHeadline(values, false, 'Corvana', month);

  it('says that the share of voice rose or fell when it really did', () => {
    expect(of(line('share_of_voice', 0.14, 0.11, 'real_change'))).toBe(
      'Share of voice rose from 11% to 14% in November',
    );
    expect(of(line('share_of_voice', 0.11, 0.14, 'real_change'))).toBe(
      'Share of voice fell from 14% to 11% in November',
    );
  });

  it('shows a decimal when whole numbers would hide the change', () => {
    expect(of(line('share_of_voice', 0.139, 0.135, 'real_change'))).toBe(
      'Share of voice rose from 13.5% to 13.9% in November',
    );
  });

  it('says that it held, or moved within normal swing', () => {
    expect(of(line('share_of_voice', 0.14, 0.138, 'within_normal_swing'))).toBe(
      'Share of voice held at 14% in November',
    );
    expect(of(line('share_of_voice', 0.14, 0.12, 'within_normal_swing'))).toBe(
      'Share of voice was 14% in November, within normal swing',
    );
  });

  it('falls back to the mention rate when no brand was named at all', () => {
    const none: HeadlineValue = {
      metric: 'share_of_voice',
      now: stateValue('not_enough_mentions'),
      before: null,
    };
    expect(of(none, line('mention_rate', 0, 0, 'within_normal_swing'))).toBe(
      'Mention rate held at 0% in November',
    );
    expect(of(none)).toBe('Too few answers in November for a number');
  });

  it('is a baseline the first time (F6-14)', () => {
    expect(monthlyHeadline([line('mention_rate', 0.13, null)], true, 'Corvana', month)).toBe(
      'Baseline: Corvana named in 13.0% of answers',
    );
  });
});

describe('a week’s headline', () => {
  const of = (...values: HeadlineValue[]) => weeklyHeadline(values, false, 'Corvana', week);

  it('names its first real change', () => {
    expect(
      of(
        line('mention_rate', 0.35, 0.34, 'within_normal_swing'),
        line('share_of_voice', 0.14, 0.1, 'real_change'),
        line('citation_rate', 0.2, 0.1, 'real_change'),
      ),
    ).toBe('Share of voice rose to 14.0%, a real change');
  });

  it('calls a higher place an improvement, not a rise', () => {
    expect(of(line('average_position', 2.1, 3.4, 'real_change'))).toBe(
      'Average position improved to 2.1, a real change',
    );
    expect(of(line('average_position', 3.4, 2.1, 'real_change'))).toBe(
      'Average position slipped to 3.4, a real change',
    );
  });

  it('claims no more than the verdicts do', () => {
    const swing = line('mention_rate', 0.35, 0.34, 'within_normal_swing');
    expect(of(swing)).toBe('No real changes this week; every metric is within normal swing');
    expect(of(swing, line('citation_rate', 0.2, null))).toBe('No real changes this week');
    expect(of(line('mention_rate', 0.35, null, 'baseline'))).toBe(
      'No verdict this week: there is too little to compare',
    );
    // A partial check gives numbers and no verdict (F2-20).
    expect(of(line('mention_rate', 0.35, 0.2))).toBe('No verdict this week: there is too little to compare');
    expect(of(swing, line('share_of_voice', 0.3, 0.2, 'baseline'))).toBe(
      'Share of voice was 30.0% this week, against 20.0% last week',
    );
    expect(of({ metric: 'mention_rate', now: stateValue('not_enough_runs'), before: null })).toBe(
      'Too few answers this week for a number',
    );
  });
});
