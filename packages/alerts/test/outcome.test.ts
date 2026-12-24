import { describe, expect, it } from 'vitest';
import { judgeCheck, outcomeOf, readCheckOutcome, settle } from '../src';
import { checkToJudge, shareAnswers, weekBefore, WEEK } from './world';

/* What is kept of a check beside its alerts: how much there is to learn, and why nothing was said (F7-08). */

const ON = { sov_drop: true, new_rival: true, wrong_fact: true };
const weeks = (count: number, mentions: number) => [
  ...Array.from({ length: count }, (_, index) => ({
    on: weekBefore(count - index),
    answers: shareAnswers('ai_mode', { mentions: 36, of: 200 }),
  })),
  { on: WEEK, answers: shareAnswers('ai_mode', { mentions, of: 200 }) },
];
const outcome = (count: number, mentions: number, live = true) => {
  const verdict = judgeCheck(checkToJudge(weeks(count, mentions)));
  const settlement = settle({ verdict, known: [], rules: ON, muted: false });
  return outcomeOf(verdict, settlement, { live, muted: false });
};

describe('the outcome of a check', () => {
  it('says how each series was judged and how each finding was told, and reads back', () => {
    const kept = outcome(4, 18);
    expect(kept).toEqual({
      live: true,
      muted: false,
      series: [null, 'ai_mode'].map((engine) => ({
        engine,
        outcome: 'fires',
        checks_left: 0,
        swing_unknown: false,
      })),
      found: ['sov_drop:all', 'sov_drop:ai_mode'].map((key) => ({ key, told: 'new' })),
    });
    expect(readCheckOutcome(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
  });

  it('says how many checks the learning state still takes', () => {
    expect(outcome(1, 18).series[0]).toMatchObject({ outcome: 'learning', checks_left: 2 });
  });

  it('has told nobody of anything while alerts are off', () => {
    expect(outcome(4, 18, false).found.map(({ told }) => told)).toEqual([null, null]);
  });

  it('is nothing when it is not one', () => {
    expect(readCheckOutcome({})).toBeNull();
    expect(
      readCheckOutcome({ live: true, muted: false, series: [{ engine: 'perplexity' }], found: [] }),
    ).toBeNull();
  });
});
