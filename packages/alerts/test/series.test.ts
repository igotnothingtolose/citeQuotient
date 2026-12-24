import { describe, expect, it } from 'vitest';
import { addDays, type Engine, type MetricAnswer } from '@cq/core';
import { alertWords, judgeCheck, type Verdict } from '../src';
import {
  BRISKLY,
  CLIENT,
  ENGINES,
  PIPELOOP,
  PLACE,
  WEEK,
  answersOf,
  checkToJudge,
  named,
  promptIds,
  shareAnswers,
  weekBefore,
  type Round,
} from './world';

/* The share-of-voice rule in a project: its five series and the edge cases of section 4.7 (F7-02, F7-09). */

const HIGH = { mentions: 36, of: 200 };
const LOW = { mentions: 18, of: 200 };
const AI_MODE: Engine = 'ai_mode';

/** Four weeks at one share on an engine, then this week's answers. */
const weeks = (
  now: Partial<Round> & Pick<Round, 'answers'>,
  before = shareAnswers(AI_MODE, HIGH),
): Round[] => [
  ...[4, 3, 2, 1].map((back) => ({ on: weekBefore(back), answers: before })),
  { on: WEEK, ...now },
];
const outcomeOf = (verdict: Verdict, engine: Engine | null) =>
  verdict.series.find((series) => series.engine === engine)?.outcome;
const drops = (verdict: Verdict) =>
  verdict.findings.filter((finding) => finding.rule === 'sov_drop').map((finding) => finding.key);

describe('which series a drop is in (F7-02)', () => {
  it('judges each engine and all of them, and tells the whole first', () => {
    const verdict = judgeCheck(checkToJudge(weeks({ answers: shareAnswers(AI_MODE, LOW) })));
    expect(verdict.series.map((series) => series.engine)).toEqual([null, 'ai_mode']);
    expect(drops(verdict)).toEqual(['sov_drop:all', 'sov_drop:ai_mode']);
  });

  it('finds a drop on one engine that the whole hides', () => {
    const others = (['chatgpt', 'gemini', 'ai_overview'] as const).flatMap((engine) =>
      shareAnswers(engine, HIGH),
    );
    const verdict = judgeCheck(
      checkToJudge(
        weeks({ answers: [...others, ...shareAnswers(AI_MODE, LOW)] }, [
          ...others,
          ...shareAnswers(AI_MODE, HIGH),
        ]),
      ),
    );
    expect(drops(verdict)).toEqual(['sov_drop:ai_mode']);
    expect(outcomeOf(verdict, null)).toBe('no_alert');
  });

  it('says nothing when the rule is off, and still knows how much there is to learn', () => {
    const off = { sov_drop: false, new_rival: true, wrong_fact: true };
    const input = checkToJudge(weeks({ answers: shareAnswers(AI_MODE, LOW) }), { rules: off });
    const verdict = judgeCheck(input);
    expect(verdict.findings).toEqual([]);
    expect(outcomeOf(verdict, AI_MODE)).toBe('fires');
  });
});

describe('checks that never alert the agency (F7-09, SP-36)', () => {
  it('a partial check', () => {
    const verdict = judgeCheck(
      checkToJudge(weeks({ answers: shareAnswers(AI_MODE, LOW), partial: ['p03'] })),
    );
    expect(verdict.findings).toEqual([]);
    expect(outcomeOf(verdict, AI_MODE)).toBe('partial');
  });

  it('an engine that stopped answering: that is for us', () => {
    // AI Mode answers half of what it usually does, and every brand's mentions halve with it.
    const full = [...shareAnswers('chatgpt', HIGH), ...shareAnswers(AI_MODE, HIGH)];
    const half = full.map((answer, index): MetricAnswer =>
      answer.engine === AI_MODE && index % 2 === 0 ? { ...answer, status: 'error', brands: [] } : answer,
    );
    const verdict = judgeCheck(checkToJudge(weeks({ answers: half }, full)));
    expect(verdict.thin).toEqual(['ai_mode']);
    expect(outcomeOf(verdict, AI_MODE)).toBe('low_coverage');
    // The whole is moved by it, so it says nothing either; the engine that answered is judged.
    expect(outcomeOf(verdict, null)).toBe('low_coverage');
    expect(outcomeOf(verdict, 'chatgpt')).toBe('no_alert');
    expect(verdict.findings).toEqual([]);
  });

  it('AI Overviews that stopped appearing for many prompts', () => {
    const full = shareAnswers('ai_overview', HIGH);
    const gone = full.map((answer, index): MetricAnswer =>
      index % 3 === 0 ? { ...answer, status: 'no_ai_overview', brands: [] } : answer,
    );
    const verdict = judgeCheck(checkToJudge(weeks({ answers: gone }, full)));
    expect(verdict.thin).toEqual(['ai_overview']);
    expect(verdict.findings).toEqual([]);
  });

  it('a changed prompt set: the series starts again', () => {
    const renamed = shareAnswers(AI_MODE, LOW).map((answer) =>
      answer.prompt_id === 'p01' ? { ...answer, prompt_id: 'p01-edited' } : answer,
    );
    const verdict = judgeCheck(checkToJudge(weeks({ answers: renamed })));
    expect(verdict.series[0]).toMatchObject({ outcome: 'learning', judgement: { checks_left: 3 } });
    expect(verdict.findings).toEqual([]);
  });
});

describe('an engine that changed (F7-09)', () => {
  const labelled = (answers: readonly MetricAnswer[], model_label: string): MetricAnswer[] =>
    answers.map((answer) => ({ ...answer, model_label }));
  const before = labelled(shareAnswers('gemini', HIGH), '3.5 Flash-Lite');

  it('holds the drop and sends one note instead', () => {
    const verdict = judgeCheck(
      checkToJudge(weeks({ answers: labelled(shareAnswers('gemini', LOW), '4 Hydrogen') }, before)),
    );
    expect(verdict.findings.map((finding) => finding.key)).toEqual(['engine_changed:gemini']);
    expect(outcomeOf(verdict, 'gemini')).toBe('held');
    expect(outcomeOf(verdict, null)).toBe('held');
    const [note] = verdict.findings;
    expect(note && alertWords(note, { ...PLACE, project: null })).toMatchObject({
      head: 'Gemini',
      text: 'its model label changed from “3.5 Flash-Lite” to “4 Hydrogen”. Share-of-voice alerts were held for Corvana CRM in this check.',
      subject: 'Gemini changed: share-of-voice alerts held for this check',
    });
  });

  it('sends the note when no brand moved, too: nothing was judged on that engine', () => {
    const verdict = judgeCheck(
      checkToJudge(weeks({ answers: labelled(shareAnswers('gemini', HIGH), '4 Hydrogen') }, before)),
    );
    expect(outcomeOf(verdict, 'gemini')).toBe('held');
    expect(verdict.findings.map((finding) => finding.key)).toEqual(['engine_changed:gemini']);
  });

  it('sends it when only the alert over all engines was held', () => {
    // Gemini's own swing is not measured yet, so its own series is still learning.
    const input = checkToJudge(
      weeks({ answers: labelled(shareAnswers('gemini', LOW), '4 Hydrogen') }, before),
    );
    const sigma: typeof input.noise.sigma = (engine, metric) =>
      engine === 'gemini' ? null : input.noise.sigma(engine, metric);
    const verdict = judgeCheck({ ...input, noise: { ...input.noise, sigma } });
    expect(outcomeOf(verdict, 'gemini')).toBe('learning');
    expect(outcomeOf(verdict, null)).toBe('held');
    expect(verdict.findings.map((finding) => finding.key)).toEqual(['engine_changed:gemini']);
  });

  /** Gemini's answers from two models side by side, `share` of them from the newer one. */
  const mixed = (answers: readonly MetricAnswer[], share: number): MetricAnswer[] =>
    answers.map((answer, index) => ({
      ...answer,
      model_label: (index * 37) % 100 < share * 100 ? '4 Hydrogen' : '3.5 Flash-Lite',
    }));

  it('judges an engine that answers from two models side by side, as Gemini did on 4 December', () => {
    const verdict = judgeCheck(
      checkToJudge(
        weeks(
          { answers: mixed(shareAnswers('gemini', LOW), 0.6) },
          mixed(shareAnswers('gemini', HIGH), 0.63),
        ),
      ),
    );
    expect(outcomeOf(verdict, 'gemini')).toBe('fires');
    expect(drops(verdict)).toEqual(['sov_drop:all', 'sov_drop:gemini']);
  });

  it('holds when the newer model takes over a good part of the answers', () => {
    const verdict = judgeCheck(
      checkToJudge(
        weeks({ answers: mixed(shareAnswers('gemini', LOW), 0.6) }, mixed(shareAnswers('gemini', HIGH), 0.1)),
      ),
    );
    expect(outcomeOf(verdict, 'gemini')).toBe('held');
    const [note] = verdict.findings;
    expect(note?.rule === 'engine_changed' && note.facts.model).toMatchObject({
      label: '4 Hydrogen',
      previous: '3.5 Flash-Lite',
    });
  });

  it('holds when every tracked brand moves the same way at once, with no label to show for it', () => {
    const prompts = promptIds(50);
    const naming = (share: number) => () =>
      answersOf(prompts, [AI_MODE], ({ index }) => ({
        // Each brand in its own share of the answers, and names nobody tracks in the rest.
        brands: [CLIENT.id, PIPELOOP.id, BRISKLY.id, 'name:other']
          .filter((id, at) => id === 'name:other' || (index * 7 + at * 13) % 100 < share)
          .map((id, at) => named(id, at + 1)),
      }));
    const verdict = judgeCheck(checkToJudge(weeks({ answers: naming(15)() }, naming(60)())));
    expect(outcomeOf(verdict, AI_MODE)).toBe('held');
    expect(verdict.findings.map((finding) => finding.key)).toEqual(['engine_changed:ai_mode']);
    const [note] = verdict.findings;
    expect(note?.rule === 'engine_changed' && note.facts.moved).toBe('down');
    expect(note && alertWords(note, { ...PLACE, project: null }).text).toBe(
      'every tracked brand moved the same way at once, so the engine most likely changed. Share-of-voice alerts were held for Corvana CRM in this check.',
    );
  });

  it('is no news to a project that is still learning, or has the rule off', () => {
    const rounds = weeks({ answers: labelled(shareAnswers('gemini', LOW), '4 Hydrogen') }, before);
    expect(judgeCheck(checkToJudge(rounds.slice(2))).findings).toEqual([]);
    expect(judgeCheck(checkToJudge(rounds, { sigmaPoints: null })).findings).toEqual([]);
    const off = { sov_drop: false, new_rival: true, wrong_fact: true };
    expect(judgeCheck(checkToJudge(rounds, { rules: off })).findings).toEqual([]);
  });
});

describe('daily prompts (F7-02)', () => {
  /** One answer per engine a day; each day's row reads its last 3 days. */
  const days = (values: readonly ('high' | 'low')[]): Round[] =>
    values.map((value, index) => ({
      on: addDays('2026-12-06', index - values.length + 1),
      answers: answersOf(
        promptIds(60),
        [AI_MODE],
        ({ prompt }) => ({
          brands: [
            ...(prompt < (value === 'high' ? 24 : 8) ? [CLIENT.id] : []),
            PIPELOOP.id,
            `name:other${prompt % 5}`,
          ].map((id, at) => named(id, at + 1)),
        }),
        [1],
      ),
    }));
  const month = (low: number): Round[] =>
    days([
      ...Array.from({ length: 34 - low }, () => 'high' as const),
      ...Array.from({ length: low }, () => 'low' as const),
    ]);
  const daily = { cadence: 'daily' } as const;

  it('fires on the second drop in a row, not on the first', () => {
    const first = judgeCheck(checkToJudge(month(3), daily));
    expect(first.series.find((series) => series.engine === AI_MODE)?.judgement.drop.outcome).toBe('fires');
    expect(first.findings).toEqual([]);
    const second = judgeCheck(checkToJudge(month(6), daily));
    expect(drops(second)).toEqual(['sov_drop:all', 'sov_drop:ai_mode']);
    const [drop] = second.findings;
    expect(drop && alertWords(drop, PLACE).text).toBe(
      'share of voice fell from 16.7% to 6.3% over its last 3 daily checks, the second drop in a row. Normal swing is about 4 points.',
    );
  });

  it('says which prompts it is about when the project asks both ways', () => {
    const verdict = judgeCheck(checkToJudge(month(6), { ...daily, both: true }));
    const [drop] = verdict.findings;
    expect(drop && alertWords(drop, PLACE).text).toMatch(/^share of voice on daily prompts fell from/);
  });

  it('is learning for 28 daily checks', () => {
    const verdict = judgeCheck(checkToJudge(month(6).slice(-20), daily));
    expect(verdict.series[0]).toMatchObject({ outcome: 'learning', judgement: { checks_left: 8 } });
    expect(verdict.findings).toEqual([]);
  });
});

it('reads all four engines', () => {
  const answers = ENGINES.flatMap((engine) => shareAnswers(engine, HIGH));
  const verdict = judgeCheck(checkToJudge(weeks({ answers }, answers)));
  expect(verdict.series.map((series) => series.engine)).toEqual([null, ...ENGINES]);
  expect(verdict.series.every((series) => series.outcome === 'no_alert')).toBe(true);
});
