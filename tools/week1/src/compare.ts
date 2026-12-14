/**
 * Step 02's comparisons with the stored 4 Dec answers:
 * - the Hindi language code against `en` (section 4.4, WK-03);
 * - mobile against desktop (section 4.5, WK-04);
 * - the Gate 1 live-check comparison (section 4.6), ported from `run_test.py compare`.
 *
 * These are one-off checks of the data source, not product metrics, and every figure carries its
 * counts. A side with nothing to count shows "none" or an empty cell, never a zero rate (SP-35).
 */
import { ENGINE_LABELS, ENGINES, type Engine } from '@cq/core';
import type { CsvRow } from './csv';
import { pyFixed } from './python';
import type { ResultRow } from './report';

// ---------------------------------------------------------------------------------------------
// Gate 1: brands seen live against the brands the API found (section 4.6)
// ---------------------------------------------------------------------------------------------

/** 'ROI Hunt (3/3); EZ Rankings (1/3)' -> ROI Hunt [3, 3], EZ Rankings [1, 3], as `run_test.py`'s parse_freq. */
export function parseFrequencies(value: string | undefined): Map<string, readonly [number, number]> {
  const out = new Map<string, readonly [number, number]>();
  for (const part of (value ?? '').split('; ').filter((x) => x !== '')) {
    const match = /^(.*) \((\d+)\/(\d+)\)$/.exec(part);
    if (match) out.set(match[1] ?? '', [Number(match[2]), Number(match[3])]);
  }
  return out;
}

/** live_checks.json: per prompt, per engine, the brands seen in a signed-out browser. */
export interface LiveChecks {
  readonly checked_on?: string;
  readonly method?: string;
  readonly checks: Readonly<Record<string, Readonly<Record<string, readonly string[] | null | undefined>>>>;
}

export interface Ratio {
  readonly count: number;
  readonly of: number;
}

export interface Gate1Result {
  readonly engine: Engine;
  /** Brands seen live that the API found in at least one of its runs. */
  readonly found: Ratio;
  /** Brands the API found in every run that were also seen live. */
  readonly trusted: Ratio;
  readonly overview: CsvRow | undefined;
}

/**
 * `run_test.py compare` for one provider: per engine, "found" and "trusted" over the prompts
 * the live check covers. It reads the report's summary.csv and surface_overview.csv rows.
 */
export function gate1(
  summary: readonly CsvRow[],
  overview: readonly CsvRow[],
  live: LiveChecks,
): Gate1Result[] {
  const byPair = new Map(summary.map((row) => [`${String(row.prompt_id)} ${String(row.surface)}`, row]));
  return ENGINES.map((engine) => {
    let found = 0;
    let seen = 0;
    let trusted = 0;
    let stable = 0;
    for (const [promptId, engines] of Object.entries(live.checks)) {
      const liveBrands = engines[engine];
      const row = byPair.get(`${promptId} ${engine}`);
      if (liveBrands === null || liveBrands === undefined || !row) continue;
      const api = parseFrequencies(String(row.brands_by_frequency ?? ''));
      found += liveBrands.filter((brand) => api.has(brand)).length;
      seen += liveBrands.length;
      const everyRun = [...api].filter(([, [runs, of]]) => of !== 0 && runs === of).map(([brand]) => brand);
      trusted += everyRun.filter((brand) => liveBrands.includes(brand)).length;
      stable += everyRun.length;
    }
    return {
      engine,
      found: { count: found, of: seen },
      trusted: { count: trusted, of: stable },
      overview: overview.find((row) => row.surface === engine),
    };
  });
}

/** "33/35 = 94%", formatted as `run_test.py` formats it; empty when there is nothing to count. */
export const ratioText = ({ count, of }: Ratio) =>
  of === 0 ? '' : `${count}/${of} = ${pyFixed((100 * count) / of, 0)}%`;

export const GATE1_FIELDS = [
  'provider',
  'surface',
  'live_brands_found_by_api',
  'every_run_brands_seen_live',
  'answers_present',
  'answers_with_sources',
  'avg_brands_per_answer',
  'run_to_run_consistency',
  'agreement_between_providers',
  'failed',
  'cost_usd',
] as const;

/**
 * comparison.csv's rows, as `run_test.py compare` writes them with DataForSEO as the only
 * provider: with no second provider there is nothing to agree with, so that column is empty.
 */
export function gate1Rows(results: readonly Gate1Result[]): CsvRow[] {
  return results.map(({ engine, found, trusted, overview }) => ({
    provider: 'DataForSEO',
    surface: engine,
    live_brands_found_by_api: ratioText(found),
    every_run_brands_seen_live: ratioText(trusted),
    answers_present: overview?.answer_present_pct ?? '',
    answers_with_sources: overview?.answers_with_sources_pct ?? '',
    avg_brands_per_answer: overview?.avg_brands_per_answer ?? '',
    run_to_run_consistency: overview?.avg_brand_consistency ?? '',
    agreement_between_providers: '',
    failed: overview?.failed ?? '',
    cost_usd: overview?.cost_usd ?? '',
  }));
}

/** A ratio as a whole percentage, rounded as `run_test.py` rounds it; undefined with nothing to count. */
const wholePercent = (ratio: Ratio) =>
  ratio.of === 0 ? undefined : Number(pyFixed((100 * ratio.count) / ratio.of, 0));

/** What a new live check is read against: the readiness review's figures and, once agreed, D3's tolerance. */
export interface Gate1Review {
  readonly review: readonly Gate1Result[];
  /** How many percentage points below the review's published figure a score may fall (decision D3). */
  readonly points?: number;
}

/**
 * The comparison in Markdown. Read against the review, each score sits beside the review's
 * published (rounded) figure; with D3's tolerance, each is judged against that figure minus the
 * tolerance, the new score compared before rounding.
 */
export function gate1Markdown(
  title: string,
  results: readonly Gate1Result[],
  live: LiveChecks,
  answers: string,
  against?: Gate1Review,
): string {
  const points = against?.points;
  const cell = (ratio: Ratio) => ratioText(ratio) || 'not checked';
  const atReview = (ratio: Ratio | undefined) => {
    const published = ratio === undefined ? undefined : wholePercent(ratio);
    return published === undefined ? 'not checked' : `${published}%`;
  };
  const verdict = (ratio: Ratio, review: Ratio | undefined) => {
    const published = review === undefined ? undefined : wholePercent(review);
    if (ratio.of === 0) return 'not checked';
    if (published === undefined || points === undefined) return 'no review figure';
    const floor = published - points;
    return `${(100 * ratio.count) / ratio.of >= floor ? 'meets' : 'below'} (floor ${floor}%)`;
  };
  const score = (name: string) => [
    name,
    ...(against ? ['At review'] : []),
    ...(points === undefined ? [] : [`Within ${points} points`]),
  ];
  const head = [
    'Engine',
    ...score('Found'),
    ...score('Trusted'),
    'Answers with sources',
    'Run-to-run consistency',
  ];
  const body = results.map((r) => {
    const review = against?.review.find((x) => x.engine === r.engine);
    const cells = (ratio: Ratio, reviewRatio: Ratio | undefined) => [
      cell(ratio),
      ...(against ? [atReview(reviewRatio)] : []),
      ...(points === undefined ? [] : [verdict(ratio, reviewRatio)]),
    ];
    return `| ${[
      ENGINE_LABELS[r.engine],
      ...cells(r.found, review?.found),
      ...cells(r.trusted, review?.trusted),
      String(r.overview?.answers_with_sources_pct ?? ''),
      String(r.overview?.avg_brand_consistency ?? ''),
    ].join(' | ')} |`;
  });
  const prompts = Object.keys(live.checks);
  return [
    `### ${title}`,
    '',
    `Live check: ${prompts.length} prompts (${prompts.join(', ')}), checked ${live.checked_on ?? 'on a date not recorded'}. API answers: ${answers}.`,
    '',
    '"Found": brands seen live that the API returned in at least one of its 3 runs. "Trusted": brands the API returned in every run that were also seen live.',
    '',
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...body,
    '',
    against === undefined
      ? 'These are the readiness review figures that later live checks are read against.'
      : points === undefined
        ? 'No tolerance given: decision D3 sets it before the week-4 comparison is read (the proposal: at most 10 points below the readiness review).'
        : `Tolerance (decision D3): each score may fall at most ${points} points below the readiness review's published figure. The new score is compared before rounding.`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// One setting changed: Hindi code against en, mobile against desktop (sections 4.4 and 4.5)
// ---------------------------------------------------------------------------------------------

/** The share of an answer's Devanagari and Latin characters that are Devanagari; undefined with neither. */
export function devanagariShare(text: string): number | undefined {
  const devanagari = text.match(/\p{Script=Devanagari}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return devanagari + latin === 0 ? undefined : devanagari / (devanagari + latin);
}

/**
 * Common Hindi words written in Latin letters: a rough marker of Hinglish. None of them occurs in
 * the 216 stored answers to the English prompts. Words that are also English words or names (par,
 * ya, jo, do, to, teen, mere, maine, karen, abhi, kai, and se as in SE Ranking) are left out.
 */
const HINDI_WORDS = new Set([
  'hai',
  'hain',
  'mein',
  'aur',
  'ke',
  'ki',
  'ka',
  'ko',
  'bhi',
  'yeh',
  'ye',
  'woh',
  'kya',
  'kaun',
  'kaunsa',
  'kaunsi',
  'sabse',
  'liye',
  'nahi',
  'nahin',
  'apne',
  'aap',
  'aapka',
  'aapke',
  'aapki',
  'meri',
  'mera',
  'karna',
  'karne',
  'karta',
  'karti',
  'karein',
  'hota',
  'hoti',
  'hoga',
  'hogi',
  'honge',
  'wala',
  'wale',
  'wali',
  'lekin',
  'accha',
  'acchi',
  'acche',
  'achha',
  'achhi',
  'achhe',
  'jaise',
  'jaisa',
  'jaisi',
  'kuch',
  'kuchh',
  'agar',
  'toh',
  'saath',
  'chahiye',
  'sakta',
  'sakte',
  'sakti',
  'raha',
  'rahe',
  'kaafi',
  'zyada',
  'jyada',
  'chhota',
  'chhote',
  'sasta',
  'sasti',
  'bahut',
  'sirf',
  'phir',
  'thoda',
  'yahan',
  'wahan',
  'iske',
  'uske',
  'inke',
  'unke',
  'dono',
  'sabhi',
  'milta',
  'milti',
  'milte',
  'lekar',
  'tarah',
  'zaroor',
  'zarur',
]);

/** Links count as neither language: an answer's citation URLs would read as English. */
const LINKS = /\bhttps?:\/\/\S+|\bwww\.\S+/giu;

export type AnswerLanguage = 'devanagari' | 'hinglish' | 'english';

/**
 * A rough reading of an answer's language, links left out: Devanagari when at least a quarter
 * of its letters are (Hindi answers keep brand names and many terms in Latin letters; the stored
 * answers have either at most 2% or at least 35%); else Hinglish when at least 5% of its
 * Latin-letter words are common Hindi words; else English. Undefined for text with letters of
 * neither script. Reading answers side by side is the real check.
 */
export function answerLanguage(text: string): AnswerLanguage | undefined {
  const prose = text.replace(LINKS, ' ');
  const share = devanagariShare(prose);
  if (share === undefined) return undefined;
  if (share >= 0.25) return 'devanagari';
  const words = prose.toLowerCase().match(/\p{Script=Latin}+/gu) ?? [];
  const hindi = words.filter((word) => HINDI_WORDS.has(word)).length;
  return words.length > 0 && hindi >= 0.05 * words.length ? 'hinglish' : 'english';
}

/** One side of a comparison: the report's rows and the answer texts by tag (prompt|engine|run). */
export interface Side {
  readonly results: readonly ResultRow[];
  readonly texts: ReadonlyMap<string, string>;
}

const tagOfRow = (row: ResultRow) => `${row.prompt_id}|${row.surface}|${row.run}`;
const pairOfRow = (row: ResultRow) => `${row.prompt_id} ${row.surface}`;
const list = (value: string | undefined) => (value ?? '').split('; ').filter((item) => item !== '');

export interface Languages {
  readonly devanagari: number;
  readonly hinglish: number;
  readonly english: number;
}

export interface SideFigures {
  readonly tasks: number;
  /** Tasks whose answer was collected. */
  readonly answers: number;
  /** Collected answers with answer text; on AI Overviews, answers where Google showed one. */
  readonly present: number;
  /** The answers with text, by rough language. */
  readonly languages: Languages;
  readonly brandsPerAnswer: number | undefined;
  /** Answers with text that cite at least one source, as `run_test.py report` counts them. */
  readonly withSources: number;
  readonly errors: readonly string[];
  readonly models: readonly string[];
}

function figures(rows: readonly ResultRow[], texts: ReadonlyMap<string, string>): SideFigures {
  const answered = rows.filter((row) => row.status === 'done');
  const present = answered.filter((row) => row.answer_present === 'yes');
  const languages = { devanagari: 0, hinglish: 0, english: 0 };
  for (const row of present) {
    const language = answerLanguage(texts.get(tagOfRow(row)) ?? '');
    if (language) languages[language] += 1;
  }
  const brands = present.reduce((sum, row) => sum + (row.brand_count ?? 0), 0);
  return {
    tasks: rows.length,
    answers: answered.length,
    present: present.length,
    languages,
    brandsPerAnswer: present.length === 0 ? undefined : brands / present.length,
    withSources: present.filter((row) => (row.cited_count ?? 0) > 0).length,
    errors: rows
      .filter((row) => row.status !== 'done')
      .map((row) => `${row.status} ${String(row.message ?? '')}`.trim()),
    models: [...new Set(answered.map((row) => row.model ?? '').filter((model) => model !== ''))].sort(),
  };
}

/**
 * Of the baseline's brands (or cited sources) for each prompt and engine, taken over its
 * collected runs, how many the variant's collected runs also have. A pair the variant collected
 * no answer for is skipped: a failed task is an error, not a brand that went missing.
 */
function overlap(
  variant: readonly ResultRow[],
  baseline: readonly ResultRow[],
  field: 'brands' | 'cited_sources',
): Ratio {
  const unions = (rows: readonly ResultRow[]) => {
    const out = new Map<string, Set<string>>();
    for (const row of rows.filter((r) => r.status === 'done')) {
      const set = out.get(pairOfRow(row)) ?? new Set<string>();
      for (const item of list(row[field])) set.add(item);
      out.set(pairOfRow(row), set);
    }
    return out;
  };
  const variantItems = unions(variant);
  let count = 0;
  let of = 0;
  for (const [pair, baselineItems] of unions(baseline)) {
    const found = variantItems.get(pair);
    if (!found) continue;
    of += baselineItems.size;
    count += [...baselineItems].filter((item) => found.has(item)).length;
  }
  return { count, of };
}

export interface ComparisonRow {
  readonly engine: Engine;
  /** The prompts' language for the Hindi test (hi, hinglish), or "all". */
  readonly group: string;
  readonly variant: SideFigures;
  readonly baseline: SideFigures;
  readonly brandsKept: Ratio;
  /** Cited sources: domains, and Google Business Profile citations as gbp:<name>. */
  readonly sourcesKept: Ratio;
}

/**
 * Per engine (and per prompt language when `byLanguage`), the variant against the baseline. The
 * baseline is limited to the prompt and engine pairs the variant asked.
 */
export function compareSides(variant: Side, baseline: Side, byLanguage: boolean): ComparisonRow[] {
  const pairs = new Set(variant.results.map(pairOfRow));
  const base = baseline.results.filter((row) => pairs.has(pairOfRow(row)));
  const groups = byLanguage
    ? [...new Set(variant.results.map((row) => String(row.language ?? '')))].sort()
    : ['all'];
  const rows: ComparisonRow[] = [];
  for (const engine of ENGINES) {
    for (const group of groups) {
      const pick = (side: readonly ResultRow[]) =>
        side.filter((row) => row.surface === engine && (group === 'all' || row.language === group));
      const variantRows = pick(variant.results);
      if (variantRows.length === 0) continue;
      const baselineRows = pick(base);
      rows.push({
        engine,
        group,
        variant: figures(variantRows, variant.texts),
        baseline: figures(baselineRows, baseline.texts),
        brandsKept: overlap(variantRows, baselineRows, 'brands'),
        sourcesKept: overlap(variantRows, baselineRows, 'cited_sources'),
      });
    }
  }
  return rows;
}

const share = (part: number, whole: number) => (whole === 0 ? '' : `${part}/${whole}`);
const decimal = (value: number | undefined) => (value === undefined ? '' : pyFixed(value, 1));
const percent = ({ count, of }: Ratio) =>
  of === 0 ? '' : `${count}/${of} (${pyFixed((100 * count) / of, 0)}%)`;
const LANGUAGES = ['devanagari', 'hinglish', 'english'] as const;
const LANGUAGE_HEADINGS: Readonly<Record<AnswerLanguage, string>> = {
  devanagari: 'Devanagari',
  hinglish: 'Hinglish',
  english: 'English',
};

/** The comparison as CSV rows; column names carry the two labels (hi and en, mobile and desktop). */
export function comparisonCsv(
  rows: readonly ComparisonRow[],
  labels: readonly [string, string],
  withLanguages: boolean,
): { rows: CsvRow[]; fields: string[] } {
  const [v, b] = labels;
  const sides = (name: string, value: (side: SideFigures) => string) => ({
    fields: [`${v}_${name}`, `${b}_${name}`],
    cells: (r: ComparisonRow) => ({
      [`${v}_${name}`]: value(r.variant),
      [`${b}_${name}`]: value(r.baseline),
    }),
  });
  const columns = [
    sides('answers', (s) => share(s.answers, s.tasks)),
    sides('answer_present', (s) => share(s.present, s.answers)),
    ...(withLanguages
      ? LANGUAGES.map((language) => sides(language, (s) => share(s.languages[language], s.present)))
      : []),
    sides('brands_per_answer', (s) => decimal(s.brandsPerAnswer)),
    sides('with_sources', (s) => share(s.withSources, s.present)),
  ];
  const brandsKept = `${b}_brands_also_in_${v}`;
  const sourcesKept = `${b}_sources_also_in_${v}`;
  return {
    fields: [
      'engine',
      'prompt_language',
      ...columns.flatMap((c) => c.fields),
      brandsKept,
      sourcesKept,
      `${v}_errors`,
      `${v}_models`,
      `${b}_models`,
    ],
    rows: rows.map((r) => {
      const row: Record<string, string> = { engine: r.engine, prompt_language: r.group };
      for (const column of columns) Object.assign(row, column.cells(r));
      row[brandsKept] = percent(r.brandsKept);
      row[sourcesKept] = percent(r.sourcesKept);
      row[`${v}_errors`] = r.variant.errors.join('; ');
      row[`${v}_models`] = r.variant.models.join('; ');
      row[`${b}_models`] = r.baseline.models.join('; ');
      return row;
    }),
  };
}

const PROMPT_LANGUAGES: Readonly<Record<string, string>> = {
  hi: 'Hindi',
  hinglish: 'Hinglish',
  en: 'English',
};

/** The comparison in Markdown, for the run folder and docs/data/week1-report.md. */
export function comparisonMarkdown(
  title: string,
  intro: string,
  rows: readonly ComparisonRow[],
  labels: readonly [string, string],
  withLanguages: boolean,
): string {
  const [v, b] = labels;
  const both = (x: string, y: string) => `${v} ${x || 'none'}, ${b} ${y || 'none'}`;
  const grouped = rows.some((r) => r.group !== 'all');
  const head = [
    'Engine',
    ...(grouped ? ['Prompts'] : []),
    'Answers collected',
    'Answer present',
    ...(withLanguages ? LANGUAGES.map((language) => LANGUAGE_HEADINGS[language]) : []),
    'Brands per answer',
    `${b} brands also in ${v}`,
    'With sources',
    `${b} cited sources also in ${v}`,
    `${v} errors`,
  ];
  const body = rows.map((r) => {
    const errors = [...new Set(r.variant.errors)];
    const cells = [
      ENGINE_LABELS[r.engine],
      ...(grouped ? [PROMPT_LANGUAGES[r.group] ?? r.group] : []),
      both(share(r.variant.answers, r.variant.tasks), share(r.baseline.answers, r.baseline.tasks)),
      both(share(r.variant.present, r.variant.answers), share(r.baseline.present, r.baseline.answers)),
      ...(withLanguages
        ? LANGUAGES.map((language) =>
            both(
              share(r.variant.languages[language], r.variant.present),
              share(r.baseline.languages[language], r.baseline.present),
            ),
          )
        : []),
      both(decimal(r.variant.brandsPerAnswer), decimal(r.baseline.brandsPerAnswer)),
      percent(r.brandsKept) || 'none to compare',
      both(
        share(r.variant.withSources, r.variant.present),
        share(r.baseline.withSources, r.baseline.present),
      ),
      percent(r.sourcesKept) || 'none to compare',
      errors.length === 0 ? 'none' : `${r.variant.errors.length}: ${errors.join('; ')}`,
    ];
    return `| ${cells.join(' | ')} |`;
  });
  const models = (side: (r: ComparisonRow) => SideFigures) =>
    [...new Set(rows.flatMap((r) => side(r).models))].sort().join(', ') || 'none recorded';
  return [
    `### ${title}`,
    '',
    intro,
    '',
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...body,
    '',
    `Answers collected: out of tasks. Answer present: answers with text, out of answers collected; on AI Overviews, whether Google showed one. With sources: answers citing at least one source, out of answers present. "Also in": for each prompt and engine, the ${b} brands (or cited sources) over its collected runs that the ${v} runs also have; a pair with no ${v} answer is left out.`,
    ...(withLanguages
      ? [
          '',
          'Languages are read roughly, per answer with text and leaving links out: Devanagari when at least a quarter of its letters are (Hindi answers keep brand names in Latin letters); Hinglish when at least 5% of its Latin-letter words are common Hindi words (hai, mein, aur, ke ...); English otherwise. The side-by-side reading of three answers (side_by_side.md in the run folder) is the real check.',
        ]
      : []),
    '',
    `Model labels: ${v} ${models((r) => r.variant)}; ${b} ${models((r) => r.baseline)}.`,
    '',
  ].join('\n');
}
