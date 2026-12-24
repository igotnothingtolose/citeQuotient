import { describe, expect, it } from 'vitest';
import type { Engine, MetricAnswer, StoredClaim } from '@cq/core';
import { alertLine, alertWords, judgeCheck, readFinding, type ClaimsRead, type SheetLine } from '../src';
import { SAMPLE_ALERTS, SAMPLE_CLIENT } from '../src/sample';
import {
  ENGINES,
  PIPELOOP,
  BRISKLY,
  PLACE,
  PROJECT,
  WEEK,
  answersOf,
  checkId,
  checkToJudge,
  named,
  promptIds,
  sampleAlert,
  shareAnswers,
  weekBefore,
} from './world';

/*
 * Acceptance criterion 1: the requirements' three sample messages, from the answers of the weeks behind
 * them through the metric layer and the rules to the exact words.
 */

interface Share {
  readonly mentions: number;
  readonly of: number;
}

describe('the sample alerts (step 14 section 5)', () => {
  it('a share-of-voice drop', () => {
    const { input, expected } = sampleAlert<{
      project: string;
      engine: Engine;
      prompts: number;
      previous: Share[];
      now: Share;
      sigma_points: number;
      gained: { rival: string; prompts: number };
    }>('f7-share-of-voice');
    expect([input.project, input.gained.rival]).toEqual([PROJECT.name, PIPELOOP.name]);
    // PipeLoop is in every run of this week's last prompts, where it was in none the week before.
    const others =
      (gained: number) =>
      ({ index, prompt }: { index: number; prompt: number }): string[] => [
        ...(prompt < 10 || prompt >= input.prompts - gained ? [PIPELOOP.id] : []),
        BRISKLY.id,
        `name:other${index % 7}`,
      ];
    const weeks = [
      ...input.previous.map((share, index) => ({
        on: weekBefore(input.previous.length - index),
        answers: shareAnswers(input.engine, share, { prompts: input.prompts, others: others(0) }),
      })),
      {
        on: WEEK,
        answers: shareAnswers(input.engine, input.now, {
          prompts: input.prompts,
          others: others(input.gained.prompts),
        }),
      },
    ];
    const verdict = judgeCheck(checkToJudge(weeks, { sigmaPoints: input.sigma_points }));
    const drop = verdict.findings.find(
      (finding) => finding.rule === 'sov_drop' && finding.facts.engine === input.engine,
    );
    expect(drop?.rule === 'sov_drop' && drop.facts).toMatchObject({ mentions: 18, of: 200, week: WEEK });
    expect(drop && alertLine(alertWords(drop, PLACE))).toBe(expected);
  });

  it('a new rival', () => {
    const { input, expected } = sampleAlert<{
      name: string;
      previous_weeks: number[];
      answers: number;
      valid: number;
      requested: number;
      prompts: number;
    }>('f7-new-rival');
    const prompts = promptIds(input.requested / (ENGINES.length * 3));
    /** A week's answers, the first `count` of six prompts' naming it; a few never answer. */
    const week = (count: number): MetricAnswer[] => {
      let left = count;
      let broken = input.requested - input.valid;
      return answersOf(prompts, ENGINES, ({ prompt }) => {
        if (prompt < input.prompts && left > 0) {
          left -= 1;
          return { new_brands: [{ key: 'ledgerly', name: input.name, seen_by: ['llm'], counts_for: null }] };
        }
        if (prompt >= input.prompts && broken > 0) {
          broken -= 1;
          return { status: 'error' };
        }
        return {};
      });
    };
    const verdict = judgeCheck(
      checkToJudge([
        ...input.previous_weeks.map((count, index) => ({
          on: weekBefore(input.previous_weeks.length - index),
          answers: week(count),
        })),
        { on: WEEK, answers: week(input.answers) },
      ]),
    );
    expect(verdict.findings.map((finding) => alertLine(alertWords(finding, PLACE)))).toEqual([expected]);
  });

  it('a wrong fact', () => {
    const { input, expected } = sampleAlert<{
      engine: Engine;
      prompts: number;
      runs: number;
      claim: Omit<StoredClaim, 'contradicts'>;
      facts_sheet: Omit<SheetLine, 'id'>[];
    }>('f7-wrong-fact');
    const prompts = promptIds(input.prompts);
    const answers = answersOf(prompts, [input.engine], () => ({ brands: [named(PIPELOOP.id, 1)] }));
    const claims = answers.map((answer): ClaimsRead => ({
      ...answer,
      check_id: checkId(answer.prompt_id, WEEK),
      claims: answer.run <= input.runs ? [{ ...input.claim, contradicts: true }] : [],
    }));
    const verdict = judgeCheck(
      checkToJudge([{ on: WEEK, answers }], {
        claims,
        sheet: input.facts_sheet.map((line, index) => ({ id: `f${index}`, ...line })),
      }),
    );
    expect(verdict.findings.map((finding) => alertLine(alertWords(finding, PLACE)))).toEqual([expected]);
    // It works on a project's very first check (F7-08), while the drop rule is still learning.
    expect(verdict.series[0]).toMatchObject({ outcome: 'learning', judgement: { checks_left: 3 } });
  });

  it('are stored with every number, and read back the same', () => {
    const { input } = sampleAlert<{ previous: Share[]; now: Share }>('f7-share-of-voice');
    const verdict = judgeCheck(
      checkToJudge([
        ...input.previous.map((share, index) => ({
          on: weekBefore(4 - index),
          answers: shareAnswers('ai_mode', share),
        })),
        { on: WEEK, answers: shareAnswers('ai_mode', input.now) },
      ]),
    );
    for (const finding of verdict.findings) {
      const stored = JSON.parse(JSON.stringify(finding.facts)) as unknown;
      expect(readFinding(finding.rule, finding.key, stored)).toEqual(finding);
    }
    expect(verdict.findings.length).toBeGreaterThan(0);
    expect(readFinding('sov_drop', 'sov_drop:all', { engine: null })).toBeNull();
  });
});

it('the message preview shows the same three (F7-06)', () => {
  const shown = Object.values(SAMPLE_ALERTS).map((finding) => alertLine(alertWords(finding, PLACE)));
  expect(SAMPLE_CLIENT).toBe(PROJECT.name);
  expect(shown).toEqual(
    ['f7-share-of-voice', 'f7-new-rival', 'f7-wrong-fact'].map((id) => sampleAlert(id).expected),
  );
  for (const { rule, key, facts } of Object.values(SAMPLE_ALERTS))
    expect(readFinding(rule, key, facts)).not.toBeNull();
});
