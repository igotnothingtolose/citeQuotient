import { describe, expect, it } from 'vitest';
import {
  auditAnswers,
  auditCostMicros,
  averagePosition,
  beforeAfter,
  cellOf,
  changeTest,
  citationRate,
  citationShare,
  citedNotNamed,
  clientLabel,
  coverage,
  effectiveN,
  fixScore,
  gapRate,
  headToHead,
  jaccard,
  mdcForPrompts,
  mentionRate,
  monthlyAnswers,
  newBrandSignal,
  rankByFirstMention,
  rateVerdict,
  sentimentShare,
  shareOfVoice,
  sovDrop,
  wilson,
  wilsonWithDesignEffect,
  winnerOf,
  winsAndLosses,
  type Cell,
  type Engine,
  type MetricAnswer,
} from '../../src';
import {
  BRISKLY,
  CLIENT,
  PIPELOOP,
  SALESMINT,
  allExampleIds,
  answer,
  cellAnswers,
  cited,
  named,
  ownCitation,
  pct,
  round,
  spread,
  times,
  workedExample,
  type WorkedExample,
} from './build';

/*
 * Acceptance criterion 1: every worked example of section 5 passes to the stated precision. Each
 * example's inputs come from fixtures/spec-examples/worked-examples.json and go through the real
 * functions, built up from answers wherever the function takes answers.
 */

type Tally = { x: number; n: number };
type Window = { mentions: number; runs: number; weeks: number };

/** An example's input in the shape the test reads, and its expected values. */
function ex<I>(id: string): { readonly i: I; readonly e: WorkedExample['expected'] } {
  const example = workedExample(id);
  return { i: example.input as unknown as I, e: example.expected };
}

const KEYS: Record<string, string> = {
  Corvana: CLIENT,
  PipeLoop: PIPELOOP,
  Briskly: BRISKLY,
  Salesmint: SALESMINT,
  others: 'name:others',
};

describe('the worked examples (section 5)', () => {
  const tested = new Set<string>();
  const example = (id: string, run: () => void): void => {
    tested.add(id);
    it(id, run);
  };

  example('f1-answers-and-cost', () => {
    const { i, e } = ex<{
      questions: number;
      engines: number;
      runs: number;
      price_micros: number;
      live_requests: number;
      live_price_micros: number;
    }>('f1-answers-and-cost');
    const n = auditAnswers(i.questions, i.engines, i.runs);
    expect(n).toBe(e.answers);
    expect(auditCostMicros({ answers: n, priceMicros: i.price_micros }) / 1e6).toBeCloseTo(
      e.base_cost_usd as number,
      6,
    );
    expect((i.live_requests * i.live_price_micros) / 1e6).toBeCloseTo(e.live_cost_usd as number, 6);
    const total = auditCostMicros({
      answers: n,
      priceMicros: i.price_micros,
      liveRequests: i.live_requests,
      livePriceMicros: i.live_price_micros,
    });
    expect(total).toBe(672_000);
    expect(total / 1e6).toBeCloseTo(e.total_cost_usd as number, 6);
  });

  example('f1-coverage', () => {
    const { i, e } = ex<{ returned: number; requested: number }>('f1-coverage');
    const answers = times(i.requested, (n) =>
      answer({ prompt_id: `p${n % 20}`, run: (n % 3) + 1, status: n < i.returned ? 'ok' : 'missing' }),
    );
    expect(pct(coverage(answers).value)).toBe(e.coverage_pct);
  });

  example('f1-mention-rate', () => {
    const { i, e } = ex<{
      non_branded_valid: number;
      non_branded_naming: number;
      branded_valid: number;
      branded_naming: number;
    }>('f1-mention-rate');
    const headline = spread(
      i.non_branded_valid,
      (n) => ({
        brands: n < i.non_branded_naming ? [named(CLIENT)] : [named(PIPELOOP)],
      }),
      19,
    );
    const branded = spread(i.branded_valid, () => ({ prompt_id: 'branded', brands: [named(CLIENT)] }));
    expect(pct(mentionRate(headline, CLIENT).value)).toBe(e.mention_rate_pct);
    expect(pct(mentionRate([...headline, ...branded], CLIENT).value)).toBe(e.with_branded_pct);
  });

  example('f1-share-of-voice', () => {
    const { i, e } = ex<{ mentions: Record<string, number> }>('f1-share-of-voice');
    const answers: MetricAnswer[] = [];
    for (const [name, count] of Object.entries(i.mentions))
      answers.push(...spread(count, () => ({ brands: [named(KEYS[name] ?? name)] })));
    for (const [name, share] of Object.entries(e.share_pct as Record<string, number>))
      expect(pct(shareOfVoice(answers, KEYS[name] ?? name).value), name).toBe(share);
  });

  example('f1-question-winner', () => {
    const { i, e } = ex<{ positions: Record<string, number[]> }>('f1-question-winner');
    const positions = i.positions;
    const cell = cellOf(
      'q',
      'chatgpt',
      cellAnswers('chatgpt', { [PIPELOOP]: positions.PipeLoop ?? [], [BRISKLY]: positions.Briskly ?? [] }),
    );
    const averages = e.average_position as Record<string, number>;
    expect(round(cell.brands.find((b) => b.key === PIPELOOP)?.average_position, 2)).toBe(averages.PipeLoop);
    expect(round(cell.brands.find((b) => b.key === BRISKLY)?.average_position, 2)).toBe(averages.Briskly);
    expect(winnerOf(cell)?.brands.map((brand) => brand.name)).toEqual([e.winner]);
  });

  example('f1-fix-scores', () => {
    const { i, e } = ex<{
      questions: number;
      engines: number;
      fixes: { cells: number; severity: number; confidence: number; effort: number }[];
    }>('f1-fix-scores');
    const scores = i.fixes.map((fix) =>
      round(fixScore({ ...fix, questions: i.questions, engines: i.engines }), 3),
    );
    expect(scores).toEqual(e.scores);
  });

  example('f2-mention-rate-and-range', () => {
    const { i, e } = ex<{ runs: { naming: number; valid: number }[] }>('f2-mention-rate-and-range');
    const answers = i.runs.flatMap((run, index) =>
      times(run.valid, (n) =>
        answer({ prompt_id: `p${n % 25}`, run: index + 1, brands: n < run.naming ? [named(CLIENT)] : [] }),
      ),
    );
    const mr = mentionRate(answers, CLIENT);
    expect(pct(mr.value)).toBe(e.mention_rate_pct);
    expect([pct(mr.range?.[0]), pct(mr.range?.[1])]).toEqual(e.range_pct);
    expect([mr.numerator, mr.denominator]).toEqual([e.naming, e.valid]);
    expect(mr.runs).toBe(3);
  });

  example('f2-wilson', () => {
    const { i, e } = ex<{ p: number; n: number; deff: number }>('f2-wilson');
    const plain = wilson(i.p, i.n);
    expect([pct(plain?.[0]), pct(plain?.[1])]).toEqual(e.interval_pct);
    expect(Math.round(effectiveN(i.n, i.deff))).toBe(e.n_eff);
    const clustered = wilsonWithDesignEffect(i.p, i.n, i.deff);
    expect([pct(clustered?.[0]), pct(clustered?.[1])]).toEqual(e.interval_with_deff_pct);
  });

  example('f2-share-of-voice', () => {
    const { i, e } = ex<{ client_mentions: number; all_mentions: number }>('f2-share-of-voice');
    const answers = spread(i.all_mentions, (n) => ({
      brands: [named(n < i.client_mentions ? CLIENT : `name:brand-${n % 40}`)],
    }));
    expect(pct(shareOfVoice(answers, CLIENT).value)).toBe(e.share_pct);
  });

  example('f2-average-position', () => {
    const { i, e } = ex<{ positions: number[] }>('f2-average-position');
    const answers = i.positions.map((position, n) =>
      answer({ run: (n % 3) + 1, brands: [named(CLIENT, position)] }),
    );
    expect(round(averagePosition(answers, CLIENT).value, 1)).toBe(e.average_position);
  });

  example('f2-citation-rate', () => {
    const { i, e } = ex<{ citing_own: number; with_sources: number }>('f2-citation-rate');
    const answers = [
      ...spread(i.with_sources, (n) => ({
        citations: n < i.citing_own ? [ownCitation()] : [cited('g2.com')],
      })),
      ...spread(30, () => ({ citations: [] })),
    ];
    expect(pct(citationRate(answers).value)).toBe(e.citation_rate_pct);
  });

  example('f2-branded-counted-in', () => {
    const { i, e } = ex<{ naming: number; valid: number; client_mentions: number; all_mentions: number }>(
      'f2-branded-counted-in',
    );
    const mr = spread(i.valid, (n) => ({ brands: n < i.naming ? [named(CLIENT)] : [] }));
    expect(pct(mentionRate(mr, CLIENT).value)).toBe(e.mention_rate_pct);
    const sov = spread(i.all_mentions, (n) => ({
      brands: [named(n < i.client_mentions ? CLIENT : PIPELOOP)],
    }));
    expect(pct(shareOfVoice(sov, CLIENT).value)).toBe(e.share_pct);
  });

  example('f2-citation-share', () => {
    const { i, e } = ex<{ own_citations: number; all_citations: number }>('f2-citation-share');
    // 1,310 citations over 131 answers of 10 each; the first 124 citations are own.
    const answers = spread(i.all_citations / 10, (n) => ({
      citations: times(10, (c) =>
        n * 10 + c < i.own_citations ? ownCitation(`corvana-${c}.com`) : cited(`site-${c}.com`),
      ),
    }));
    expect(pct(citationShare(answers).value)).toBe(e.citation_share_pct);
  });

  example('f2-sentiment-share', () => {
    const { i, e } = ex<Record<string, { positive: number; mentions: number }>>('f2-sentiment-share');
    for (const [name, counts] of Object.entries(i)) {
      const key = KEYS[name] ?? name;
      const answers = spread(counts.mentions, (n) => ({
        brands: [named(key, 1, { sentiment: n < counts.positive ? 'positive' : 'neutral' })],
      }));
      expect(pct(sentimentShare(answers, key, 'positive').value), name).toBe(
        (e.positive_pct as Record<string, number>)[name],
      );
    }
  });

  example('f2-change-mention-rate', () => {
    const { i, e } = ex<{ this_week: Tally; last_week: Tally; deff: number }>('f2-change-mention-rate');
    const test = changeTest(i.last_week, i.this_week, i.deff);
    expect(round(test?.z, 2)).toBe(e.z);
    expect(round(test?.z_eff, 2)).toBe(e.z_eff);
    expect(
      rateVerdict({ current: i.this_week, previous: i.last_week, deff: i.deff, sigma: null }).verdict,
    ).toBe(e.verdict);
  });

  example('f2-change-citation-rate', () => {
    const { i, e } = ex<{ this_week: Tally; last_week: Tally; deff: number; sigma_points: number }>(
      'f2-change-citation-rate',
    );
    const test = changeTest(i.last_week, i.this_week, i.deff);
    expect(round(test?.z, 2)).toBe(e.z);
    expect(round(test?.z_eff, 2)).toBe(e.z_eff);
    const sigma = i.sigma_points / 100;
    expect(rateVerdict({ current: i.this_week, previous: i.last_week, deff: i.deff, sigma }).verdict).toBe(
      e.verdict,
    );
  });

  example('f2-minimum-detectable-change', () => {
    const { i, e } = ex<{
      p: number;
      deff: number;
      valid_share: number;
      engines: number;
      runs: number;
      prompts: number[];
    }>('f2-minimum-detectable-change');
    const mdc = i.prompts.map((prompts) =>
      pct(
        mdcForPrompts({
          prompts,
          p: i.p,
          deff: i.deff,
          validShare: i.valid_share,
          engines: i.engines,
          runs: i.runs,
        }),
      ),
    );
    expect(mdc).toEqual(e.mdc_points);
  });

  example('f2-volume', () => {
    const { i, e } = ex<{
      weekly_prompts: number;
      daily_prompts: number;
      weekly_runs: number;
      daily_runs: number;
      engines: number;
      price_micros: number;
    }>('f2-volume');
    const volume = monthlyAnswers({
      weeklyPrompts: i.weekly_prompts,
      dailyPrompts: i.daily_prompts,
      weeklyRuns: i.weekly_runs,
      dailyRuns: i.daily_runs,
      engines: i.engines,
    });
    expect(Math.round(volume.weekly)).toBe(e.weekly);
    expect(Math.round(volume.daily)).toBe(e.daily);
    expect(Math.round(volume.total)).toBe(e.total);
    expect(round((Math.round(volume.total) * i.price_micros) / 1e6, 2)).toBe(e.cost_usd);
  });

  example('f3-positions', () => {
    const { i, e } = ex<{ first_offsets: number[] }>('f3-positions');
    const brands = i.first_offsets.map((first_offset, n) => ({ name: `brand-${n}`, first_offset }));
    // Given in any order, they rank by offset.
    expect(rankByFirstMention([...brands].reverse()).map((brand) => brand.position)).toEqual([
      ...(e.positions as number[]),
    ]);
    expect(rankByFirstMention(brands).map((brand) => brand.first_offset)).toEqual(i.first_offsets);
  });

  example('f3-cited-not-named', () => {
    const { i, e } = ex<{ citing_own: number; not_naming: number }>('f3-cited-not-named');
    const answers = [
      ...spread(i.citing_own, (n) => ({
        citations: [ownCitation()],
        brands: n < i.not_naming ? [] : [named(CLIENT)],
      })),
      ...spread(40, () => ({ citations: [cited('g2.com')], brands: [] })),
    ];
    expect(pct(citedNotNamed(answers, CLIENT).value)).toBe(e.cited_not_named_pct);
  });

  example('f3-jaccard', () => {
    const { i, e } = ex<{ a: string[]; b: string[] }>('f3-jaccard');
    expect(jaccard(i.a, i.b)).toBe(e.jaccard);
  });

  example('f4-gap-rate', () => {
    const { i, e } = ex<{ gap_cells: number; cells: number }>('f4-gap-rate');
    const cells = times(i.cells, (n) =>
      cellOf(
        `p${Math.floor(n / 4)}`,
        'chatgpt',
        cellAnswers('chatgpt', n < i.gap_cells ? { [PIPELOOP]: [1, 1, null] } : { [CLIENT]: [1, 1, 1] }),
      ),
    );
    expect(pct(gapRate(cells, PIPELOOP, CLIENT).value)).toBe(e.gap_rate_pct);
  });

  example('f4-head-to-head', () => {
    const { i, e } = ex<{ both_present: number; rival_higher: number }>('f4-head-to-head');
    const cells = times(i.both_present, (n) =>
      cellOf(
        `p${n}`,
        'gemini',
        cellAnswers(
          'gemini',
          n < i.rival_higher
            ? { [PIPELOOP]: [1, 1, 1], [CLIENT]: [2, 2, 2] }
            : { [CLIENT]: [1, 1, 1], [PIPELOOP]: [2, 2, 2] },
        ),
      ),
    );
    // Cells where only one of them appears are not in the base.
    cells.push(cellOf('alone', 'gemini', cellAnswers('gemini', { [PIPELOOP]: [1, 1, 1] })));
    expect(pct(headToHead(cells, PIPELOOP, CLIENT).value)).toBe(e.head_to_head_pct);
  });

  example('f4-client-labels', () => {
    const { i, e } = ex<{ cells: Record<string, Record<string, (number | null)[]>> }>('f4-client-labels');
    const labels: Record<string, string | null> = {};
    const runs: Record<string, number> = {};
    const winners: Record<string, string | undefined> = {};
    for (const [engine, positions] of Object.entries(i.cells)) {
      const keyed = Object.fromEntries(
        Object.entries(positions).map(([name, list]) => [KEYS[name] ?? name, list]),
      );
      const cell = cellOf('best-crm', engine as Engine, cellAnswers(engine as Engine, keyed));
      labels[engine] = clientLabel(cell, CLIENT);
      runs[engine] = cell.brands.find((brand) => brand.key === CLIENT)?.k ?? 0;
      winners[engine] = winnerOf(cell)?.brands[0]?.name;
    }
    expect(labels).toEqual(e.labels);
    expect(runs).toEqual(e.corvana_runs);
    expect(winners).toEqual(e.winners);
    expect(Object.values(labels).filter((label) => label === 'weak')).toHaveLength(3);
  });

  example('f4-new-brand-threshold', () => {
    const { i, e } = ex<{ naming: number; valid: number; prompts: number }>('f4-new-brand-threshold');
    const signal = newBrandSignal({ named: i.naming, valid: i.valid, prompts: i.prompts });
    expect(pct(signal.f)).toBe(e.f_pct);
    expect(signal.queued).toBe(e.queued);
  });

  example('f5-f6-before-after', () => {
    const { i, e } = ex<{ before: Window; after: Window; deff: number }>('f5-f6-before-after');
    const result = beforeAfter(i.before, i.after, i.deff);
    expect(round(result.test?.z, 2)).toBe(e.z);
    expect(round(result.test?.z_eff, 2)).toBe(e.z_eff);
    expect(result.verdict).toBe(e.verdict);
  });

  example('f6-wins-and-losses', () => {
    const { i, e } = ex<{ wins: number; losses: number }>('f6-wins-and-losses');
    const before: Cell[] = [];
    const after: Cell[] = [];
    const add = (prompt: string, k0: number, k1: number): void => {
      const runs = (k: number): (number | null)[] => [1, 2, 3].map((run) => (run <= k ? 1 : null));
      before.push(
        cellOf(
          prompt,
          'ai_mode',
          cellAnswers('ai_mode', { [CLIENT]: runs(k0), [PIPELOOP]: [2, 2, 2] }, prompt),
        ),
      );
      after.push(
        cellOf(
          prompt,
          'ai_mode',
          cellAnswers('ai_mode', { [CLIENT]: runs(k1), [PIPELOOP]: [2, 2, 2] }, prompt),
        ),
      );
    };
    times(i.wins, (n) => add(`win-${n}`, 0, n % 2 === 0 ? 2 : 3));
    times(i.losses, (n) => add(`loss-${n}`, n % 2 === 0 ? 2 : 3, 0));
    add('unsettled', 1, 2);
    add('steady', 3, 3);
    const result = winsAndLosses(before, after, CLIENT);
    expect([result.wins, result.losses, result.unsettled]).toEqual([i.wins, i.losses, 1]);
    expect(result.net).toBe(e.net);
  });

  example('f7-share-of-voice-drop', () => {
    const { i, e } = ex<{
      previous: Tally[];
      now: Tally;
      now_small_drop: Tally;
      sigma_points: number;
      deff: number;
    }>('f7-share-of-voice-drop');
    const sigma = i.sigma_points / 100;
    const drop = sovDrop({ previous: i.previous, current: i.now, deff: i.deff, sigma });
    expect(round((drop.delta ?? 0) * 100, 1)).toBe(e.delta_points);
    expect(round(drop.test?.z, 2)).toBe(e.z);
    expect(round(drop.test?.z_eff, 2)).toBe(e.z_eff);
    expect(drop.outcome).toBe(e.outcome);
    const small = sovDrop({ previous: i.previous, current: i.now_small_drop, deff: i.deff, sigma });
    expect(round((small.delta ?? 0) * 100, 1)).toBe(e.small_drop_delta_points);
    expect(small.outcome).toBe(e.small_drop_outcome);
  });

  it('covers every example in the fixture', () => {
    expect([...tested].sort()).toEqual(allExampleIds().sort());
  });
});
