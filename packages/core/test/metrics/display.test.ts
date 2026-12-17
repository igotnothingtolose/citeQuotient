import { describe, expect, it } from 'vitest';
import {
  basisWords,
  changeDirection,
  changeWithVerdict,
  changeWords,
  formatCount,
  formatMetric,
  formatRange,
  formatDollars,
  formatMicros,
  mdcWords,
  monthlyCost,
  numberValue,
  stateValue,
  verdictPill,
  type MetricValue,
} from '../../src';

/*
 * Step 08 section 5's fixtures, word for word: the Corvana overview's tiles and the Northlight
 * all-clients rows (F2-11, F2-12, F2-16). The values are the worked examples' counts.
 */

const rate = (numerator: number, denominator: number, extra: Partial<MetricValue> = {}): MetricValue => ({
  ...numberValue({ value: numerator / denominator, numerator, denominator }),
  ...extra,
});

describe('the Corvana overview, as section 5 writes it', () => {
  const basis = { runs: 3, n_valid: 294, n_requested: 300 };
  const mention = rate(112, 294, { ...basis, range: [35 / 98, 39 / 98], verdict: 'within_normal_swing' });
  const voice = rate(112, 789, { ...basis, range: [35 / 267, 39 / 260], verdict: 'within_normal_swing' });
  const position: MetricValue = {
    ...numberValue({ value: 347 / 112, numerator: 347, denominator: 112, range: [110 / 38, 119 / 35] }),
    verdict: 'within_normal_swing',
  };
  const citation = rate(67, 262, { ...basis, range: [20 / 87, 24 / 87], verdict: 'real_change' });

  it('shows each tile’s value, range and basis', () => {
    expect(
      [
        ['mention_rate', mention],
        ['share_of_voice', voice],
        ['average_position', position],
        ['citation_rate', citation],
      ].map(([metric, value]) => [
        formatMetric(metric as string, value as MetricValue),
        formatRange(metric as string, (value as MetricValue).range),
        basisWords(metric as string, value as MetricValue, 'Corvana'),
      ]),
    ).toEqual([
      ['38.1%', '35.7% to 39.8%', '294 valid answers of 300'],
      ['14.2%', '13.1% to 15.0%', '789 brand mentions'],
      ['3.1', '2.9 to 3.4', '112 answers naming Corvana'],
      ['25.6%', '23.0% to 27.6%', '262 answers that show sources'],
    ]);
  });

  it('writes last week and the change in words', () => {
    expect(formatMetric('mention_rate', rate(91, 295))).toBe('30.8%');
    expect(changeWithVerdict('mention_rate', mention, rate(91, 295))).toBe(
      '+7.3 points, within normal swing',
    );
    expect(changeWithVerdict('share_of_voice', voice, rate(91, 669))).toBe(
      '+0.6 points, within normal swing',
    );
    expect(changeWithVerdict('average_position', position, numberValue({ value: 3.4 }))).toBe(
      '0.3 places higher, within normal swing',
    );
    expect(changeWithVerdict('citation_rate', citation, rate(34, 264))).toBe('+12.7 points, real change');
  });

  it('says so when there is nothing to compare, or no verdict', () => {
    expect(changeWithVerdict('mention_rate', mention, null)).toBeNull();
    expect(changeWithVerdict('mention_rate', mention, stateValue('not_enough_runs'))).toBeNull();
    expect(changeWithVerdict('mention_rate', stateValue('no_non_branded_prompts'), mention)).toBeNull();
    const { verdict: _none, ...partial } = mention;
    expect(changeWithVerdict('mention_rate', partial, rate(91, 295))).toBe('+7.3 points');
    expect(formatMetric('mention_rate', stateValue('no_ai_overview'))).toBe('No AI Overview');
    expect(formatMetric('average_position', stateValue('not_mentioned'))).toBe('Not mentioned');
  });
});

describe('the Northlight all-clients rows, as section 5 writes them', () => {
  it('writes each change with its verdict', () => {
    const rows = [
      ['mention_rate', 0.214, 0.333, 'real_change'],
      ['citation_rate', 0.18, 0.195, 'within_normal_swing'],
      ['mention_rate', 112 / 294, 91 / 295, 'within_normal_swing'],
      ['citation_rate', 67 / 262, 34 / 264, 'real_change'],
      ['mention_rate', 0.44, 0.5, 'within_normal_swing'],
      ['citation_rate', 0.312, 0.291, 'within_normal_swing'],
      ['mention_rate', 0.125, 0.035, 'within_normal_swing'],
      ['citation_rate', 0.083, 0.083, 'within_normal_swing'],
    ] as const;
    expect(
      rows.map(([metric, now, before, verdict]) => {
        const current = { ...numberValue({ value: now }), verdict };
        return `${formatMetric(metric, current)}, ${changeWithVerdict(metric, current, numberValue({ value: before }), 'table')}`;
      }),
    ).toEqual([
      '21.4%, down 11.9 points: real change',
      '18.0%, down 1.5 points: within normal swing',
      '38.1%, up 7.3 points: within normal swing',
      '25.6%, up 12.7 points: real change',
      '44.0%, down 6.0 points: within normal swing',
      '31.2%, up 2.1 points: within normal swing',
      '12.5%, up 9.0 points: within normal swing',
      '8.3%, no change',
    ]);
  });

  it('gives the change each client needs to count as real', () => {
    expect([30, 25, 20, 10, 24].map(mdcWords)).toEqual([
      '10.4 points',
      '11.4 points',
      '12.8 points',
      '18.1 points',
      '11.7 points',
    ]);
  });
});

describe('counts and places', () => {
  it('groups thousands and writes one place or several', () => {
    expect(formatCount(24829)).toBe('24,829');
    expect(changeWords('average_position', 2.1, 3.1)).toBe('1.0 place higher');
    expect(changeWords('average_position', 4.0, 3.1)).toBe('0.9 places lower');
    expect(changeWords('mention_rate', 0.2, 0.25)).toBe('−5.0 points');
  });
});

describe('the planned cost of tracking (F2-18)', () => {
  it('plans a tracked answer at $0.0017: Growth’s month as the requirements size it, and at one daily run', () => {
    const asked = monthlyCost({ weeklyPrompts: 270, dailyPrompts: 30, dailyRuns: 3 });
    expect([asked.answers, formatMicros(asked.micros), formatDollars(asked.micros)]).toEqual([
      24829,
      '$42.2093',
      '$42.21',
    ]);
    const daily = monthlyCost({ weeklyPrompts: 270, dailyPrompts: 30 });
    expect([daily.answers, formatDollars(daily.micros)]).toEqual([17629, '$29.97']);
  });
});

describe('verdict pills (F2-11, DR-02)', () => {
  const at = (value: number | null, verdict?: MetricValue['verdict']) =>
    ({ value, verdict }) as Pick<MetricValue, 'value' | 'verdict'>;

  it('says which way a real change went: a higher rate is better, a higher position number worse', () => {
    expect(changeDirection('mention_rate', 0.4, 0.3)).toBe('better');
    expect(changeDirection('mention_rate', 0.2, 0.3)).toBe('worse');
    expect(changeDirection('average_position', 2.4, 3.1)).toBe('better');
    expect(changeDirection('average_position', 3.4, 3.1)).toBe('worse');
    expect(changeDirection('citation_rate', 0.3, 0.3)).toBe('none');
    expect(verdictPill('mention_rate', at(0.214, 'real_change'), at(0.333))).toEqual({
      text: 'Real change',
      tone: 'worse',
    });
    expect(verdictPill('citation_rate', at(0.256, 'real_change'), at(0.129))).toEqual({
      text: 'Real change',
      tone: 'better',
    });
    expect(verdictPill('average_position', at(2.5, 'real_change'), at(3.4))).toEqual({
      text: 'Real change',
      tone: 'better',
    });
  });

  it('names a swing, an early week and a baseline in words, never as a bare arrow', () => {
    expect(verdictPill('mention_rate', at(0.381, 'within_normal_swing'), at(0.308))).toEqual({
      text: 'Within normal swing',
      tone: 'swing',
    });
    expect(verdictPill('mention_rate', at(0.381, 'too_early_to_tell'), at(0.308))?.text).toBe(
      'Too early to tell',
    );
    expect(verdictPill('mention_rate', at(0.381, 'baseline'), at(0.308))?.text).toBe('Baseline');
  });

  it('shows no comparison without last week, and no pill without a value or a verdict', () => {
    expect(verdictPill('mention_rate', at(0.381, 'baseline'), undefined)).toEqual({
      text: 'No comparison',
      tone: 'none',
    });
    expect(verdictPill('mention_rate', at(0.381, 'baseline'), at(null))?.text).toBe('No comparison');
    expect(verdictPill('mention_rate', at(null), at(0.3))).toBeNull();
    // A partial check's week has no verdict (S06-05): the change shows alone.
    expect(verdictPill('mention_rate', at(0.381), at(0.308))).toBeNull();
  });
});
