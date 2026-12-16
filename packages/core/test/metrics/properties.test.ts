import { describe, expect, it } from 'vitest';
import {
  ENGINES,
  SENTIMENTS,
  averagePosition,
  bootstrapRatio,
  citationRate,
  citationShare,
  citedNotNamed,
  coverage,
  mentionRate,
  seededRandom,
  sentimentShare,
  shareOfVoice,
  type AnswerStatus,
  type MetricAnswer,
  type MetricValue,
} from '../../src';
import { BRISKLY, CLIENT, PIPELOOP, answer, cited, named, ownCitation, spread, times } from './build';

/*
 * Acceptance criteria 2 and 4: rates stay within 0–1, every range holds its value, "no answer"
 * and "no AI Overview" never enter a denominator, a brand counts once per answer in share of
 * voice, and the bootstrap is the same on every run and only on totals over 20 or more prompts.
 * Random answer sets come from a seeded generator, so a failure always reproduces.
 */

const KEYS = [CLIENT, PIPELOOP, BRISKLY, 'name:zeta'];
const STATUSES: (AnswerStatus | 'missing')[] = [
  'ok',
  'ok',
  'ok',
  'ok',
  'no_answer',
  'no_ai_overview',
  'error',
  'missing',
];

function randomAnswers(seed: number, size: number, prompts: number): MetricAnswer[] {
  const random = seededRandom(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  return times(size, (i) => {
    const brands = KEYS.filter(() => random() < 0.45).map((key, index) =>
      named(key, index + 1, { sentiment: random() < 0.8 ? pick(SENTIMENTS) : null }),
    );
    return answer({
      prompt_id: `p${i % prompts}`,
      engine: pick(ENGINES),
      run: (i % 3) + 1,
      status: pick(STATUSES),
      extraction:
        random() < 0.9 ? 'complete' : pick(['llm_failed', 'llm_unavailable', 'pending_llm'] as const),
      model_label: random() < 0.5 ? 'gpt-6' : null,
      brands,
      citations: times(Math.floor(random() * 4), () =>
        random() < 0.3 ? ownCitation() : cited(pick(['g2.com', 'reddit.com', 'capterra.in', 'pipeloop.com'])),
      ),
    });
  });
}

const RATES = (answers: MetricAnswer[]): MetricValue[] => [
  mentionRate(answers, CLIENT),
  shareOfVoice(answers, CLIENT),
  shareOfVoice(answers, CLIENT, { weighted: true }),
  citationRate(answers),
  citationShare(answers),
  citedNotNamed(answers, CLIENT),
  ...SENTIMENTS.map((sentiment) => sentimentShare(answers, PIPELOOP, sentiment)),
  coverage(answers),
];

const contains = (interval: readonly [number, number] | null, value: number): boolean =>
  interval === null || (interval[0] <= value + 1e-12 && value <= interval[1] + 1e-12);

describe('properties of every metric', () => {
  for (const seed of times(40, (n) => 1000 + n)) {
    const answers = randomAnswers(seed, 60 + (seed % 7) * 40, seed % 2 === 0 ? 24 : 6);

    it(`rates stay within 0–1 and ranges hold their value (seed ${seed})`, () => {
      for (const metric of RATES(answers)) {
        expect(metric.value === null).toBe(metric.state !== null);
        if (metric.value === null) continue;
        expect(metric.value).toBeGreaterThanOrEqual(0);
        expect(metric.value).toBeLessThanOrEqual(1);
        expect(contains(metric.range, metric.value)).toBe(true);
        expect(contains(metric.bootstrap, metric.value)).toBe(true);
        expect(contains(metric.interval, metric.value) || metric.interval === null).toBe(true);
        for (const bound of [...(metric.range ?? []), ...(metric.interval ?? [])]) {
          expect(bound).toBeGreaterThanOrEqual(0);
          expect(bound).toBeLessThanOrEqual(1);
        }
      }
      const position = averagePosition(answers, CLIENT);
      if (position.value !== null) {
        expect(position.value).toBeGreaterThanOrEqual(1);
        expect(contains(position.range, position.value)).toBe(true);
      }
    });

    it(`"no answer" and "no AI Overview" never enter a denominator (seed ${seed})`, () => {
      const extra = spread(50, (i) => ({
        status: i % 2 === 0 ? 'no_answer' : 'no_ai_overview',
        brands: [named(CLIENT)],
        citations: [ownCitation()],
      }));
      const before = RATES(answers);
      const after = RATES([...answers, ...extra]);
      for (const [index, metric] of before.entries()) {
        const other = after[index];
        if (!other || index === before.length - 1) continue; // coverage counts them as returned
        expect([other.value, other.numerator, other.denominator, other.n_valid]).toEqual([
          metric.value,
          metric.numerator,
          metric.denominator,
          metric.n_valid,
        ]);
      }
    });

    it(`a brand counts once per answer in share of voice (seed ${seed})`, () => {
      const doubled = answers.map((entry) => ({ ...entry, brands: [...entry.brands, ...entry.brands] }));
      for (const key of KEYS) {
        expect(shareOfVoice(doubled, key).value).toBe(shareOfVoice(answers, key).value);
        expect(shareOfVoice(doubled, key).denominator).toBe(shareOfVoice(answers, key).denominator);
      }
    });
  }
});

describe('the bootstrap (F2-19)', () => {
  const answersOver = (prompts: number): MetricAnswer[] =>
    spread(prompts * 12, (i) => ({ brands: i % 5 < 2 ? [named(CLIENT)] : [named(PIPELOOP)] }), prompts).map(
      (entry, i) => ({ ...entry, brands: i % 7 === 0 ? [] : entry.brands }),
    );

  it('gives identical intervals on every run with the same seed', () => {
    const first = mentionRate(answersOver(25), CLIENT);
    const second = mentionRate(answersOver(25), CLIENT);
    expect(first.bootstrap).not.toBeNull();
    expect(second.bootstrap).toEqual(first.bootstrap);
    const clusters = times(30, (i) => ({ numerator: i % 4, denominator: 12 }));
    expect(bootstrapRatio(clusters)).toEqual(bootstrapRatio(clusters));
    expect(bootstrapRatio(clusters, { seed: 7 })).not.toEqual(bootstrapRatio(clusters));
  });

  it('applies only to totals with 20 or more prompts', () => {
    expect(mentionRate(answersOver(19), CLIENT).bootstrap).toBeNull();
    expect(mentionRate(answersOver(20), CLIENT).bootstrap).not.toBeNull();
    // The run range stays on every number, bootstrap or not.
    expect(mentionRate(answersOver(20), CLIENT).range).not.toBeNull();
    expect(mentionRate(answersOver(19), CLIENT).range).not.toBeNull();
  });

  it('skips the bootstrap when asked to', () => {
    expect(mentionRate(answersOver(25), CLIENT, { bootstrap: false }).bootstrap).toBeNull();
  });
});
