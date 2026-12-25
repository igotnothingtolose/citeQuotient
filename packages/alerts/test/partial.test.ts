import { describe, expect, it } from 'vitest';
import type { MetricAnswer, MetricNewBrand } from '@cq/core';
import { judgeCheck, settle, type ClaimsRead, type KnownAlert, type Verdict } from '../src';
import { newRival, wrongFact } from './findings';
import {
  ENGINES,
  PIPELOOP,
  WEEK,
  answersOf,
  checkId,
  checkToJudge,
  named,
  promptIds,
  shareAnswers,
  weekBefore,
  type Round,
} from './world';

/*
 * A check some of whose answers never came back raises no alert (F2-20; step 14 sections 4.1 and 4.7;
 * S14-43). What it does to share of voice alone is in `series.test.ts`.
 */

const PROMPTS = promptIds(25);
const LEDGERLY: MetricNewBrand = {
  key: 'name:ledgerly',
  name: 'Ledgerly',
  seen_by: ['llm'],
  counts_for: null,
};
/** A wrong price in all 3 of ChatGPT's answers to one question. */
const SAYS = [1, 2, 3].map((run): ClaimsRead => ({
  prompt_id: 'p01',
  engine: 'chatgpt',
  run,
  check_id: checkId('p01', WEEK),
  claims: [
    { fact_field: 'price', claimed_value: '₹499 a month', contradicts: true, quote: 'It costs ₹499.' },
  ],
}));
const SHEET = [{ id: 'f1', field: 'price' as const, value: '₹799 a month' }];

/** Weeks up to this one: how many of a week's first questions' answers name Ledgerly, and whether it is whole. */
const weeks = (counts: readonly (number | readonly [count: number, 'partial'])[]): Round[] =>
  counts.map((each, index) => {
    const [count, partial] = typeof each === 'number' ? [each] : each;
    let left = count;
    return {
      on: weekBefore(counts.length - 1 - index),
      answers: answersOf(PROMPTS, ENGINES, ({ prompt }) => {
        const names = prompt < 6 && left > 0;
        if (names) left -= 1;
        return { brands: [named(PIPELOOP.id, 1)], ...(names ? { new_brands: [LEDGERLY] } : {}) };
      }),
      ...(partial ? { partial: ['p25'] } : {}),
    };
  });
const found = (verdict: Verdict): string[] => verdict.findings.map(({ key }) => key);
const newBrands = (...counts: Parameters<typeof weeks>[0]): string[] =>
  found(judgeCheck(checkToJudge(weeks(counts))));

describe('a new brand in a partial week', () => {
  it('is told with the next whole check, not before', () => {
    expect(newBrands(0, 0, 0, 0, 16)).toEqual(['new_rival:name:ledgerly']);
    expect(newBrands(0, 0, 0, 0, [16, 'partial'])).toEqual([]);
    expect(newBrands(0, 0, 0, 0, [16, 'partial'], 16)).toEqual(['new_rival:name:ledgerly']);
    expect(newBrands(0, 0, 0, 0, [16, 'partial'], [16, 'partial'], 16)).toEqual(['new_rival:name:ledgerly']);
    // By then it is hardly named any more.
    expect(newBrands(0, 0, 0, 0, [16, 'partial'], 2)).toEqual([]);
  });

  it('is new once: a whole check that had it could tell somebody', () => {
    expect(newBrands(0, 0, 0, 0, 16, [16, 'partial'], 16)).toEqual([]);
  });

  it('was quiet in a partial week as in a whole one', () => {
    expect(newBrands(0, 0, [2, 'partial'], 0, 16)).toEqual(['new_rival:name:ledgerly']);
  });
});

it('still tells a wrong fact on a question whose own answers are all in', () => {
  const verdict = judgeCheck(checkToJudge(weeks([0, [0, 'partial']]), { claims: SAYS, sheet: SHEET }));
  expect(found(verdict)).toEqual(['wrong_fact:chatgpt:price:499']);
});

it('closes nothing: what a partial check does not say may be in one of its missing answers', () => {
  const known = [newRival(), wrongFact()].map((finding): KnownAlert => ({
    finding,
    open: true,
    told: { on: weekBefore(3), finding },
    quiet_checks: 2,
  }));
  // Another question, whose answers are all in and say nothing wrong.
  const claims = [1, 2, 3].map((run): ClaimsRead => ({ ...SAYS[0]!, prompt_id: 'p02', run, claims: [] }));
  const after = (...last: Parameters<typeof weeks>[0]) =>
    settle({
      verdict: judgeCheck(checkToJudge(weeks([0, 0, 0, 0, ...last]), { claims, sheet: SHEET })),
      known,
      rules: { sov_drop: true, new_rival: true, wrong_fact: true },
      muted: false,
    });
  expect(after(0).closed.map(({ key, reason }) => [key, reason])).toEqual([
    ['new_rival:ledgerly', 'not_seen'],
    ['wrong_fact:chatgpt:price:499', 'not_seen'],
  ]);
  expect(after([0, 'partial'])).toEqual({ found: [], quiet: [], closed: [] });
});

it('is ours to look into when an engine stalled: its answers never came back (section 4.7)', () => {
  const full = [...shareAnswers('chatgpt', { mentions: 36, of: 200 })];
  const stalled = full.map((answer, index): MetricAnswer =>
    index % 2 === 0 ? { ...answer, status: 'missing', brands: [] } : answer,
  );
  const rounds = [
    ...[4, 3, 2, 1].map((ago) => ({ on: weekBefore(ago), answers: full })),
    { on: WEEK, answers: stalled, partial: PROMPTS },
  ];
  const verdict = judgeCheck(checkToJudge(rounds));
  expect(verdict.thin).toEqual(['chatgpt']);
  expect(verdict.findings).toEqual([]);
});
