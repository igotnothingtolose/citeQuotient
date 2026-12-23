import { describe, expect, it } from 'vitest';
import {
  EMPTY_BASIS,
  ENGINES,
  GAPS_SHOWN,
  cellOf,
  citationsByPrompt,
  citedPages,
  citedSites,
  evidenceWords,
  fixEvidence,
  lostPrompts,
  measuredUntil,
  ownCitedPages,
  pageCoverage,
  pageFreshness,
  pageScore,
  rankGaps,
  sourceWindows,
  suggestsWon,
  targetPresence,
  targetRuns,
  type Engine,
  type FixTarget,
  type MetricAnswer,
  type PageVerdict,
  type StoredCell,
  type StoredCitation,
  type StoredRun,
  type WatchedAnswer,
} from '../../src';
import { BRISKLY, CLIENT, PIPELOOP, answer, cellAnswers, cited, named, pct, round, times } from './build';

/*
 * Step 12's maths on section 5's worked numbers (F5-01 to F5-03, F5-06, F5-08, F5-11 to F5-14):
 * windows, site labels, page priority, the gap list, coverage, the client's own pages, freshness and
 * the before-and-after of a fix.
 */

const LISTICLE = 'https://bestcrmguide.in/top-10-crm-tools-indian-smes';
const ALTERNATIVES = 'https://saasreviewhub.com/pipeloop-alternatives';

const link = (url: string, over: Partial<StoredCitation> = {}): StoredCitation => ({
  position: 1,
  kind: 'website',
  title: null,
  url,
  source_url: null,
  host: new URL(url).hostname,
  site: new URL(url).hostname,
  class: 'third_party',
  brand_id: null,
  subtype: null,
  by: 'default',
  review_brand_ids: null,
  ...over,
});

const own = (path: string): StoredCitation =>
  link(`https://corvana.com${path}`, { class: 'own', brand_id: CLIENT });

const run = (
  prompt_id: string,
  citations: readonly StoredCitation[],
  engine: Engine = 'chatgpt',
  index = 1,
): StoredRun => ({
  prompt_id,
  engine,
  run: index,
  status: 'ok',
  model_label: null,
  extraction: { status: 'complete', brands: [], citations },
});

/** `counts[i]` answers to question `p{i+1}` cite the page. */
const citing = (url: string, counts: readonly number[]): StoredRun[] =>
  counts.flatMap((count, i) => times(count, (n) => run(`p${i + 1}`, [link(url)], ENGINES[n], n + 1)));

/** A stored cell of one question on one engine: who is named in which of its 3 runs. */
function stored(
  prompt: string,
  engine: Engine,
  positions: Readonly<Record<string, readonly (number | null)[]>>,
  over: Partial<StoredCell> = {},
): StoredCell {
  return {
    ...cellOf(prompt, engine, cellAnswers(engine, positions, prompt)),
    check_id: `c-${prompt}`,
    checked_on: '2026-11-30',
    intent: 'discovery',
    language: 'en',
    branded: false,
    sources: [],
    basis: { ...EMPTY_BASIS, n_requested: 3, n_valid: 3 },
    ...over,
  };
}

const RIVAL_WINS = { [PIPELOOP]: [1, 1, 1], [CLIENT]: [2, null, null] };
const CLIENT_WINS = { [CLIENT]: [1, 1, 1], [PIPELOOP]: [2, 2, 2] };

describe('the 30 days (F5-01, F5-03)', () => {
  it('end today and are compared with the 30 before', () => {
    expect(sourceWindows(new Date('2026-12-05T21:30:00Z'))).toEqual({
      current: { from: '2026-11-06', to: '2026-12-06' },
      previous: { from: '2026-10-07', to: '2026-11-06' },
    });
  });
});

describe('site labels on the sample sites (F5-02)', () => {
  /** `total` answers cite the site, `naming` of them name the client. */
  const site = (name: string, total: number, naming: number): MetricAnswer[] =>
    times(total, (i) =>
      answer({
        prompt_id: `p${i % 6}`,
        engine: ENGINES[i % 4],
        run: (i % 3) + 1,
        brands: i < naming ? [named(CLIENT)] : [named(PIPELOOP)],
        citations: [cited(name)],
      }),
    );

  it('are Missing at none, Unique at all and Shared between', () => {
    const sites = citedSites(
      [
        ...site('saasreviewhub.com', 58, 0),
        ...site('reddit.com', 47, 0),
        ...site('crmratings.in', 36, 17),
        ...site('startupstack.in', 21, 21),
        ...site('once.in', 2, 2),
      ],
      CLIENT,
    );
    expect(sites.map((entry) => [entry.site, entry.answers, entry.label])).toEqual([
      ['saasreviewhub.com', 58, 'missing'],
      ['reddit.com', 47, 'missing'],
      ['crmratings.in', 36, 'shared'],
      ['startupstack.in', 21, 'unique'],
      // Cited alongside the client, but in fewer than 3 answers.
      ['once.in', 2, null],
    ]);
    const ratings = sites[2];
    expect(pct((ratings?.naming ?? 0) / (ratings?.answers ?? 1), 0)).toBe(47);
    // The answers behind the count are the ones passed in.
    expect(ratings?.citing).toHaveLength(36);
    expect(ratings?.citing.every((entry) => entry.citations[0]?.site === 'crmratings.in')).toBe(true);
  });
});

describe('page priority (F5-06)', () => {
  const lost = new Set(['p1', 'p2', 'p3', 'p4', 'p5']);

  it('gives the listicle 17 and “PipeLoop alternatives” 10', () => {
    const [listicle] = citedPages(citing(LISTICLE, [2, 2, 1, 1, 2, 1]));
    const [alternatives] = citedPages(citing(ALTERNATIVES, [2, 2, 1, 1]));
    expect(listicle).toMatchObject({ answers: 9, prompts: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'] });
    expect(alternatives).toMatchObject({ answers: 6, prompts: ['p1', 'p2', 'p3', 'p4'] });
    const counts = citationsByPrompt(listicle?.citing ?? []);
    expect([...counts.values()]).toEqual([2, 2, 1, 1, 2, 1]);
    expect(pageScore(counts, lost)).toBe(17);
    expect(pageScore(citationsByPrompt(alternatives?.citing ?? []), new Set(['p1', 'p2']))).toBe(10);
    expect(pageScore(new Map(), lost)).toBe(0);
  });

  it('calls a question lost when a tracked rival wins it on any engine in its latest check', () => {
    const untracked = { 'name:ledgerly': [1, 1, 1] };
    expect(
      lostPrompts(
        [
          stored('p1', 'chatgpt', CLIENT_WINS),
          stored('p1', 'gemini', RIVAL_WINS),
          stored('p2', 'chatgpt', CLIENT_WINS),
          // Nobody we track wins it.
          stored('p3', 'chatgpt', untracked),
          // Shared with the client: not lost.
          stored('p4', 'chatgpt', { [PIPELOOP]: [1, 2, null], [CLIENT]: [2, 1, null] }),
          // Won this week, after being lost the week before.
          stored('p5', 'chatgpt', RIVAL_WINS, { check_id: 'c-old', checked_on: '2026-11-23' }),
          stored('p5', 'chatgpt', CLIENT_WINS),
          // A question that names the client is counted nowhere.
          stored('p6', 'chatgpt', RIVAL_WINS, { branded: true }),
          stored('p7', 'chatgpt', { [BRISKLY]: [1, 2, null] }),
        ],
        CLIENT,
      ),
    ).toEqual(new Set(['p1', 'p7']));
  });

  it('lists the top 20 of 60 gaps and archives the rest (F5-14)', () => {
    const pages = times(60, (i) => ({
      url: `https://s${String(i).padStart(2, '0')}.in/`,
      score: i,
      answers: 3,
    }));
    const { shown, archived } = rankGaps(pages, () => true);
    expect(shown).toHaveLength(GAPS_SHOWN);
    expect(shown[0]?.score).toBe(59);
    expect(shown.at(-1)?.score).toBe(40);
    expect(archived).toHaveLength(40);
  });

  it('never lets a page nobody could check take a gap’s place', () => {
    const pages = [
      ...times(30, (i) => ({ url: `https://gap${i}.in/`, score: 100 - i, answers: 3, gap: true })),
      ...times(25, (i) => ({ url: `https://blocked${i}.in/`, score: 100.5 - i, answers: 3, gap: false })),
      { url: 'https://weak.in/', score: 1, answers: 3, gap: false },
    ];
    const { shown, archived } = rankGaps(pages, (page) => page.gap);
    expect(shown.filter((page) => page.gap)).toHaveLength(20);
    expect(shown.filter((page) => !page.gap)).toHaveLength(20);
    // The two are listed together by score.
    expect(shown.slice(0, 3).map((page) => page.url)).toEqual([
      'https://blocked0.in/',
      'https://gap0.in/',
      'https://blocked1.in/',
    ]);
    // Below the last gap listed, a page that could not be checked is archived too.
    expect(archived).toContainEqual(expect.objectContaining({ url: 'https://weak.in/' }));
    // Without 20 gaps, everything that fits is listed.
    expect(rankGaps(pages.slice(28), (page) => page.gap).shown).toHaveLength(22);
  });

  it('orders equal scores by answers, then by address', () => {
    const pages = [
      { url: 'https://b.in/', score: 4, answers: 2 },
      { url: 'https://c.in/', score: 4, answers: 3 },
      { url: 'https://a.in/', score: 4, answers: 2 },
    ];
    expect(rankGaps(pages, () => true).shown.map((page) => page.url)).toEqual([
      'https://c.in/',
      'https://a.in/',
      'https://b.in/',
    ]);
  });
});

describe('coverage of cited pages (F5-13)', () => {
  it('is the share of checked pages that name the client: 11 of 48', () => {
    const verdicts: (PageVerdict | null)[] = [
      ...times(11, () => 'names_you' as const),
      ...times(30, () => 'rivals_not_you' as const),
      ...times(7, () => 'no_rivals' as const),
      // Neither of these was decided, so neither counts (SP-35).
      ...times(5, () => 'not_checked' as const),
      ...times(3, () => 'not_sure' as const),
      null,
    ];
    const coverage = pageCoverage(verdicts);
    expect(coverage).toMatchObject({ numerator: 11, denominator: 48, state: null });
    expect(pct(coverage.value)).toBe(22.9);
  });

  it('is “not checked”, never 0%, before any page is decided', () => {
    expect(pageCoverage([null, 'not_checked', 'not_sure'])).toMatchObject({
      value: null,
      state: 'not_checked',
    });
  });
});

describe('your cited pages (F5-03)', () => {
  const [NOW, THEN] = ['2026-11-30T03:00:00Z', '2026-10-26T03:00:00Z'];
  const on = (at: string, runs: readonly StoredRun[]) => runs.map((each) => ({ ...each, at: new Date(at) }));
  const cites = (path: string, count: number, engines: number): StoredRun[] =>
    times(count, (i) => run(`p${i % 5}`, [own(path)], ENGINES[i % engines], (i % 3) + 1));

  it('counts answers now and the change on the 30 days before', () => {
    const pages = ownCitedPages(
      on(NOW, [
        ...cites('/pricing', 41, 3),
        ...cites('/features/whatsapp', 64, 4),
        ...cites('/blog/crm-for-real-estate', 6, 1),
        ...cites('/new', 2, 1),
        ...citing(LISTICLE, [3]),
      ]),
      on(THEN, [
        ...cites('/features/whatsapp', 42, 4),
        ...cites('/pricing', 32, 3),
        ...cites('/blog/crm-for-real-estate', 9, 1),
      ]),
    );
    expect(pages.map((page) => [page.url, page.answers, page.engines.length, page.change])).toEqual([
      ['https://corvana.com/features/whatsapp', 64, 4, 22],
      ['https://corvana.com/pricing', 41, 3, 9],
      ['https://corvana.com/blog/crm-for-real-estate', 6, 1, -3],
      ['https://corvana.com/new', 2, 1, 2],
    ]);
  });

  it('says in words whether a change is more than normal swing, by the page’s share of the answers (DR-02)', () => {
    // Four weekly checks of 12 questions on 4 engines, 3 runs each: 576 answers in each window.
    const weeks = (first: string, citing: number): (StoredRun & { at: Date })[] =>
      times(576, (i) => ({
        ...run(`p${i % 12}`, i < citing ? [own('/features/whatsapp')] : [], ENGINES[i % 4], (i % 3) + 1),
        at: new Date(Date.parse(first) + (i % 4) * 7 * 86_400_000),
      }));
    const verdict = (now: number, then: number, share = 1) =>
      ownCitedPages(
        weeks('2026-11-09T03:00:00Z', now),
        weeks('2026-10-12T03:00:00Z', then).slice(0, 576 * share),
      )[0]?.verdict;
    // 64 of 576 against 42: z = 2.24, and 1.51 with the design effect of 2.2.
    expect(verdict(64, 42)).toBe('within_normal_swing');
    // 90 against 42: z = 4.44, 2.99 with the design effect.
    expect(verdict(90, 42)).toBe('real_change');
    // Half the checks and half the citations: the count doubled, the share did not move.
    expect(verdict(64, 32, 0.5)).toBe('within_normal_swing');
    // Nothing to compare with yet.
    expect(verdict(64, 0, 0)).toBe('too_early_to_tell');
  });
});

describe('freshness (F5-08, F5-14)', () => {
  const now = new Date('2026-12-05T09:00:00Z');

  it('calls a page stale after 12 months, and a page without a date unknown', () => {
    expect(pageFreshness(new Date('2025-11-05T00:00:00Z'), now)).toBe('stale');
    expect(pageFreshness(new Date('2026-01-05T00:00:00Z'), now)).toBe('fresh');
    // Exactly 12 months is not over them.
    expect(pageFreshness(new Date('2025-12-05T09:00:00Z'), now)).toBe('fresh');
    expect(pageFreshness(null, now)).toBe('unknown');
    expect(pageFreshness(new Date('not a date'), now)).toBe('unknown');
  });
});

describe('the questions a fix targets (F5-09, F5-11)', () => {
  const everywhere = (prompt_id: string) => ({ prompt_id, engines: null });

  it('says how often the client is named on them in the latest check', () => {
    const cells = [
      stored('p1', 'chatgpt', { [CLIENT]: [1, 2, null] }),
      stored('p1', 'gemini', { [CLIENT]: [3, null, null] }),
      stored('p2', 'chatgpt', { [PIPELOOP]: [1, 1, 1] }),
      stored('p3', 'chatgpt', { [CLIENT]: [1, 1, 1] }),
    ];
    expect(targetPresence(cells, [everywhere('p1'), everywhere('p2')], CLIENT)).toMatchObject({
      numerator: 3,
      denominator: 9,
      n_valid: 9,
    });
    // A fix for one engine is measured on that engine.
    expect(targetPresence(cells, [{ prompt_id: 'p1', engines: ['chatgpt'] }], CLIENT)).toMatchObject({
      numerator: 2,
      denominator: 3,
    });
    expect(targetPresence(cells, [everywhere('p9')], CLIENT)).toMatchObject({ state: 'not_checked' });
    const branded = [stored('p8', 'chatgpt', { [CLIENT]: [1, 1, 1] }, { branded: true })];
    expect(targetPresence(branded, [everywhere('p8')], CLIENT)).toMatchObject({
      state: 'no_non_branded_prompts',
    });
  });

  it('knows how many runs they give in 4 weeks', () => {
    const weekly = { engines: null, schedule: 'weekly' as const, branded: false };
    // Section 5: 6 questions × 4 engines × 3 runs × 4 weeks.
    expect(targetRuns(times(6, () => weekly))).toBe(288);
    expect(targetRuns([weekly, { ...weekly, branded: true }])).toBe(48);
    expect(targetRuns([{ ...weekly, engines: ['chatgpt'], schedule: 'daily' }])).toBe(28);
  });
});

/** The checks of `weeks`, one a week: each question on 4 engines, 3 runs, naming the client `mentions` times in all. */
function weekly(weeks: readonly string[], questions: number, mentions: number): WatchedAnswer[] {
  let left = mentions;
  return weeks.flatMap((week) =>
    times(questions, (q) => q).flatMap((q) =>
      ENGINES.flatMap((engine) =>
        times(3, (r) => {
          const names = left > 0;
          if (names) left -= 1;
          return {
            at: new Date(`${week}T09:00:00Z`),
            branded: false,
            version: `p${q + 1}`,
            answer: answer({
              prompt_id: `p${q + 1}`,
              engine,
              run: r + 1,
              brands: names ? [named(CLIENT)] : [],
            }),
          };
        }),
      ),
    ),
  );
}

describe('before and after a fix (F5-11, F5-12)', () => {
  const done = new Date('2026-10-14T10:00:00Z');
  const before = ['2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05'];
  const after = ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16'];
  const targets: FixTarget[] = times(6, (i) => ({ prompt_id: `p${i + 1}`, engines: null }));
  const evidenceOf = (answers: readonly WatchedAnswer[], on: readonly FixTarget[] = targets) =>
    fixEvidence({ done, targets: on, answers, clientKey: CLIENT });

  it('suggests “Won” on the sample: 17 of 288 runs to 49 of 288', () => {
    const evidence = evidenceOf([
      ...weekly(before, 6, 17),
      // The week the fix was done and the one after it are skipped.
      ...weekly(['2026-10-12', '2026-10-19'], 6, 144),
      ...weekly(after, 6, 49),
      // Weeks later than the fifth say nothing about this fix.
      ...weekly(['2026-11-23'], 6, 72),
    ]);
    expect(evidence).toMatchObject({
      before: { mentions: 17, runs: 288, weeks: 4 },
      after: { mentions: 49, runs: 288, weeks: 4 },
      deff: 2.2,
      verdict: 'real_change',
    });
    expect(round(evidence.z, 2)).toBe(4.19);
    expect(round(evidence.z_eff, 2)).toBe(2.82);
    expect(suggestsWon(evidence)).toBe(true);
    expect(evidenceWords(evidence, 6)).toBe(
      'Presence on the 6 target questions rose from 17 of 288 runs (5.9%) in the 4 weeks before to 49 of 288 (17.0%) in weeks 2 to 5 after.',
    );
  });

  it('is too early to tell with one week after, whatever it shows', () => {
    const evidence = evidenceOf([...weekly(before, 6, 17), ...weekly(after.slice(0, 1), 6, 72)]);
    expect(evidence).toMatchObject({ after: { runs: 72, weeks: 1 }, verdict: 'too_early_to_tell', z: null });
    expect(suggestsWon(evidence)).toBe(false);
    expect(evidenceWords(evidence, 6)).toBe(
      'A verdict needs at least 2 weeks of “after” data and 100 runs in each window. Before: 17 of 288 runs (5.9%).',
    );
  });

  it('needs 100 runs on each side, and says so when no more will come', () => {
    const two = targets.slice(0, 2);
    const evidence = evidenceOf([...weekly(before, 2, 0), ...weekly(after, 2, 96)], two);
    expect(evidence).toMatchObject({
      before: { runs: 96 },
      after: { runs: 96 },
      verdict: 'too_early_to_tell',
    });
    expect(suggestsWon(evidence)).toBe(false);
    expect(evidenceWords(evidence, 2, true)).toBe(
      'No verdict: 96 runs in the 4 weeks before and 96 in weeks 2 to 5 after. A verdict needs at least 2 weeks of “after” data and 100 runs in each window.',
    );
  });

  it('never suggests “Won” for a fall or within normal swing', () => {
    const fall = evidenceOf([...weekly(before, 6, 49), ...weekly(after, 6, 17)]);
    expect(fall.verdict).toBe('real_change');
    expect(suggestsWon(fall)).toBe(false);
    expect(evidenceWords(fall, 6)).toMatch(/^Presence on the 6 target questions fell from 49 of 288 runs/);
    const swing = evidenceOf([...weekly(before, 6, 17), ...weekly(after, 6, 24)]);
    expect(swing.verdict).toBe('within_normal_swing');
    expect(suggestsWon(swing)).toBe(false);
  });

  it('counts only the fix’s own questions, engines and valid answers, never a branded one', () => {
    const answers = weekly(before, 3, 0);
    const chatgpt: FixTarget[] = [{ prompt_id: 'p1', engines: ['chatgpt'] }];
    expect(evidenceOf(answers, chatgpt).before.runs).toBe(12);
    expect(
      evidenceOf(answers.map((entry) => ({ ...entry, branded: entry.answer.prompt_id === 'p1' }))).before
        .runs,
    ).toBe(96);
    expect(
      evidenceOf(answers.map((entry) => ({ ...entry, answer: { ...entry.answer, status: 'no_answer' } }))),
    ).toMatchObject({ before: { runs: 0 }, delta: null, verdict: 'too_early_to_tell' });
    expect(evidenceWords(evidenceOf([]), 6)).toMatch(/No answers from the 4 weeks before\.$/);
  });

  it('compares only questions asked in the same words before and after', () => {
    const answers = [...weekly(before, 9, 17), ...weekly(after, 9, 49)];
    const nine = times(9, (i) => ({ prompt_id: `p${i + 1}`, engines: null }));
    const changed = answers.flatMap((entry) => {
      const isAfter = entry.at > done;
      switch (entry.answer.prompt_id) {
        case 'p7': // Edited in between: a new version.
          return [isAfter ? { ...entry, version: 'p7-2' } : entry];
        case 'p8': // Paused once the fix was done.
          return isAfter ? [] : [entry];
        case 'p9': // Added after it.
          return isAfter ? [entry] : [];
        default:
          return [entry];
      }
    });
    const evidence = evidenceOf(changed, nine);
    expect(evidence).toMatchObject({ before: { runs: 288 }, after: { runs: 288 }, left_out: 3 });
    expect(evidenceWords(evidence, 9)).toMatch(
      /3 questions are left out: they were edited, paused or added in these weeks\.$/,
    );
    // Before there is a second week to compare, everything known is shown.
    const early = evidenceOf(
      changed.filter((entry) => entry.at < new Date('2026-11-01T00:00:00Z')),
      nine,
    );
    expect(early).toMatchObject({ before: { runs: 8 * 48 }, left_out: 0, verdict: 'too_early_to_tell' });
  });

  it('is measured until the Sunday of the fifth week', () => {
    expect(measuredUntil(done)).toBe('2026-11-22');
    expect(measuredUntil(new Date('2026-11-10T10:00:00Z'))).toBe('2026-12-20');
  });

  it('says a level presence and one question in plain words', () => {
    const level = evidenceOf([...weekly(before, 6, 20), ...weekly(after.slice(0, 2), 6, 10)]);
    expect(evidenceWords(level, 1)).toBe(
      'Presence on the target question was 20 of 288 runs (6.9%) in the 4 weeks before and 10 of 144 (6.9%) in the 2 weeks measured since.',
    );
  });
});
