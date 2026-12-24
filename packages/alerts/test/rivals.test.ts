import { describe, expect, it } from 'vitest';
import { addDays, type MetricAnswer, type MetricCitation, type MetricNewBrand } from '@cq/core';
import { judgeCheck, type CheckToJudge } from '../src';
import {
  CLIENT,
  ENGINES,
  PIPELOOP,
  WEEK,
  answersOf,
  checkToJudge,
  named,
  promptIds,
  weekBefore,
  type Round,
} from './world';

/* The new-rival rule (F7-03; step 14 section 4.2): new to a project, not only in its queue. */

const PROMPTS = promptIds(25);
const LEDGERLY: MetricNewBrand = { key: 'ledgerly', name: 'Ledgerly', seen_by: ['llm'], counts_for: null };

/** A week of 300 answers, the first `count` of six prompts' naming a brand. */
const naming = (
  count: number,
  brand: MetricNewBrand = LEDGERLY,
  citations: readonly MetricCitation[] = [],
): MetricAnswer[] => {
  let left = count;
  return answersOf(PROMPTS, ENGINES, ({ prompt }) => {
    if (prompt >= 6 || left === 0) return { brands: [named(PIPELOOP.id, 1)] };
    left -= 1;
    return { brands: [named(PIPELOOP.id, 1)], new_brands: [brand], citations };
  });
};
/** Named in so many answers in each of the weeks, the last being this one; null for a week nobody asked. */
const weeks = (
  counts: readonly (number | null)[],
  ...rest: Parameters<typeof naming> extends [number, ...infer R] ? R : never
): Round[] =>
  counts.flatMap((count, index) =>
    count === null ? [] : [{ on: weekBefore(counts.length - 1 - index), answers: naming(count, ...rest) }],
  );
const alerts = (rounds: readonly Round[], over: Partial<CheckToJudge> = {}) =>
  judgeCheck(checkToJudge(rounds, over)).findings.filter((finding) => finding.rule === 'new_rival');

describe('after 4 weeks under 1% (F7-03)', () => {
  it('fires when the name reaches 2% or 3 prompts', () => {
    expect(alerts(weeks([0, 0, 0, 0, 16]))).toHaveLength(1);
    // Two of 300 answers name it in each earlier week: 0.7%.
    expect(alerts(weeks([2, 2, 2, 2, 16]))).toHaveLength(1);
    // Three answers on three prompts are 1%, and enough prompts.
    expect(alerts(weeks([0, 0, 0, 0, 3]))).toHaveLength(1);
    expect(alerts(weeks([0, 0, 0, 0, 2]))).toEqual([]);
  });

  it('does not when any of the 4 weeks had it in 1% of answers', () => {
    expect(alerts(weeks([3, 0, 0, 0, 16]))).toEqual([]);
    expect(alerts(weeks([0, 0, 0, 3, 16]))).toEqual([]);
    // Five weeks ago is not one of them.
    expect(alerts(weeks([16, 0, 0, 0, 0, 16]))).toHaveLength(1);
  });

  it('does not before a project has 4 weeks to tell by, or when one of them was not counted', () => {
    for (const young of [[16], [0, 16], [0, 0, 16], [0, 0, 0, 16]]) expect(alerts(weeks(young))).toEqual([]);
    expect(alerts(weeks([0, 0, null, 0, 16]))).toEqual([]);
  });

  it('fires in the first week only, and the queue still has it after that', () => {
    const verdict = judgeCheck(checkToJudge(weeks([0, 0, 0, 0, 16, 16])));
    expect(verdict.findings).toEqual([]);
    expect(verdict.queued?.map((name) => name.key)).toEqual(['new_rival:ledgerly']);
  });
});

describe('what is no rival', () => {
  it('a review site’s, a shop’s or a community’s name', () => {
    const site: MetricCitation = {
      kind: 'website',
      class: 'third_party',
      subtype: 'directory',
      site: 'saasreviewhub.com',
      brand_id: null,
    };
    const hub: MetricNewBrand = { ...LEDGERLY, key: 'saas review hub', name: 'SaaS Review Hub' };
    const verdict = judgeCheck(checkToJudge(weeks([0, 0, 0, 0, 16], hub, [site])));
    expect(verdict.findings).toEqual([]);
    expect(verdict.queued).toEqual([]);
  });

  it('a name somebody has decided on, while the answers wait to be read again', () => {
    const rounds = weeks([0, 0, 0, 0, 16]);
    const brands = [
      { ...CLIENT, aliases: [] },
      { ...PIPELOOP, aliases: ['LEDGERLY '] },
    ];
    for (const over of [{ ignored: ['ledgerly'] }, { brands }]) {
      const verdict = judgeCheck(checkToJudge(rounds, over));
      expect(verdict.findings).toEqual([]);
      expect(verdict.queued).toEqual([]);
    }
  });

  it('is asked about when it reads like a tracked brand (Pipe-Loop)', () => {
    const apart: MetricNewBrand = { ...LEDGERLY, key: 'pipe-loop', name: 'Pipe-Loop' };
    const [finding] = alerts(weeks([0, 0, 0, 0, 16], apart));
    expect(finding?.rule === 'new_rival' && finding.facts.part_of).toEqual({
      brand_id: PIPELOOP.id,
      name: PIPELOOP.name,
    });
  });

  it('is asked about when it carries the client’s own name (Corvana Desk)', () => {
    const desk: MetricNewBrand = {
      ...LEDGERLY,
      key: 'corvana desk',
      name: 'Corvana Desk',
      counts_for: CLIENT.id,
    };
    const [finding] = alerts(weeks([0, 0, 0, 0, 16], desk));
    expect(finding?.rule === 'new_rival' && finding.facts.part_of).toEqual({
      brand_id: CLIENT.id,
      name: CLIENT.name,
    });
  });
});

describe('with daily prompts', () => {
  const daily = (count: number): Round[] =>
    Array.from({ length: 28 + count }, (_, index) => ({
      on: addDays(weekBefore(4), index),
      answers: answersOf(
        PROMPTS,
        ENGINES,
        ({ prompt }) => ({
          brands: [named(PIPELOOP.id, 1)],
          ...(index >= 28 && prompt < 4 ? { new_brands: [LEDGERLY] } : {}),
        }),
        [1],
      ),
    }));

  it('waits for the week’s third day, when a project asks daily alone', () => {
    const at = (days: number) => judgeCheck(checkToJudge(daily(days), { cadence: 'daily' }));
    expect(at(1).queued).toBeNull();
    expect(at(2).findings).toEqual([]);
    expect(at(3).findings.map((finding) => finding.key)).toEqual(['new_rival:ledgerly']);
  });

  it('leaves the week to the weekly check, when a project asks both ways', () => {
    const verdict = judgeCheck(checkToJudge(daily(3), { cadence: 'daily', both: true }));
    expect(verdict.queued).toBeNull();
    expect(verdict.findings).toEqual([]);
  });
});

it('says nothing when the rule is off', () => {
  const rules = { sov_drop: true, new_rival: false, wrong_fact: true };
  expect(alerts(weeks([0, 0, 0, 0, 16]), { rules })).toEqual([]);
  expect(WEEK).toBe(weekBefore(0));
});
