/**
 * `run_test.py report`, ported line for line (decision S02-03): brands found, sources cited and
 * run-to-run consistency from saved DataForSEO answers. Over the stored answers it writes the same
 * results.csv and surface_overview.csv bytes as the Python script; summary.csv differs only in
 * the order of tied counts, which Python leaves to its randomised string hashing and this port
 * fixes as first-seen order.
 *
 * Every task is reported, including failed and missing answers, so nothing reads as a zero (SP-35).
 */
import { ENGINES } from '@cq/core';
import type { CsvRow, CsvValue } from './csv';
import {
  collapseWhitespace,
  compareCodePoints,
  head,
  htmlUnescape,
  isLowerChar,
  isUpper,
  PY_DIGIT,
  PY_SPACE,
  PY_WORD,
  pyFixed,
  pyLen,
  pySum,
  splitLines,
  splitWords,
  strip,
  stripChars,
} from './python';

/** A row of prompts.csv (id, category, language, prompt, google_location_code). */
export type PromptRow = Readonly<Record<string, string>>;
/** A row of brands.csv (category, brand, aliases separated by |, match_case yes or no). */
export type BrandRow = Readonly<Record<string, string>>;

/** One entry of tasks.json, as `run_test.py` writes it; the step 02 tools add a few fields. */
export interface TaskRecord {
  task_id: string | null;
  prompt_id: string;
  surface: string;
  run: number;
  status: string;
  message?: string;
  cost?: number;
  posted_at?: string;
  file?: string;
  fetched_at?: string;
  [extra: string]: unknown;
}

/** The parts of a DataForSEO task the report reads. */
interface Reference {
  readonly domain?: string | null;
  readonly title?: string | null;
}
interface ResultItem {
  readonly type?: string;
  readonly markdown?: string | null;
  readonly title?: string | null;
  readonly references?: readonly Reference[] | null;
  readonly items?: readonly ResultItem[] | null;
}
export interface AnswerResult {
  readonly markdown?: string | null;
  readonly model?: string | null;
  readonly datetime?: string | null;
  readonly items?: readonly ResultItem[] | null;
  readonly sources?: readonly Reference[] | null;
  readonly search_results?: readonly Reference[] | null;
  readonly brand_entities?: readonly { readonly title?: string | null }[] | null;
  readonly fan_out_queries?: readonly string[] | null;
}
export interface SavedTask {
  readonly result?: readonly (AnswerResult | null)[] | null;
  readonly [key: string]: unknown;
}

const BOLD = new RegExp(String.raw`\*\*([^*\n]{2,70})\*\*(?!${PY_SPACE}*\\?:)`, 'gu');
const SKIP_WORDS = new RegExp(
  `^(?:best|top|rating|location|specialties|website|phone|note|tip|why|how|what|which|for |pros|cons|price|budget|step|google maps|${PY_DIGIT})`,
  'iu',
);
const TABLE_RULE = new RegExp(`^\\|${PY_SPACE}*:?-`, 'u');
const TABLE_HEADINGS = new Set(['agency', 'brand', 'product', 'name', 'crm', 'company', 'tool']);

const unique = <T>(items: Iterable<T>): T[] => [...new Set(items)];

export function looksLikeName(value: string): boolean {
  const s = strip(value);
  if (!s || s.endsWith(':') || s.endsWith('?') || SKIP_WORDS.test(s)) return false;
  if (isLowerChar(Array.from(s)[0] ?? '') || splitWords(s).length > 4) return false;
  if (pyLen(s) <= 4 && isUpper(s)) return false; // SEO, PPC, B2B ...
  return true;
}

export function normDomain(domain: string | null | undefined): string {
  const d = strip((domain ?? '').toLowerCase());
  return d.startsWith('www.') ? d.slice(4) : d;
}

const isLlm = (surface: string) => surface === 'chatgpt' || surface === 'gemini';

export function answerText(surface: string, result: AnswerResult): string {
  if (isLlm(surface)) return result.markdown || '';
  for (const item of result.items ?? []) {
    if (item.type === 'ai_overview') return item.markdown || '';
  }
  return '';
}

/** Sources the answer cites. Google Business Profile citations show as gbp:<name>. */
export function citations(surface: string, result: AnswerResult): string[] {
  const out: string[] = [];
  const add = (ref: Reference) => {
    const domain = normDomain(ref.domain);
    const title = strip(ref.title || '');
    if ((domain === 'google.com' || domain === '') && title) out.push(`gbp:${head(title, 60)}`);
    else if (domain) out.push(domain);
  };
  if (isLlm(surface)) {
    for (const source of result.sources ?? []) add(source);
  } else {
    for (const item of result.items ?? []) {
      if (item.type !== 'ai_overview') continue;
      for (const ref of item.references ?? []) add(ref);
      for (const sub of item.items ?? []) for (const ref of sub.references ?? []) add(ref);
    }
  }
  return unique(out);
}

export function searchedDomains(surface: string, result: AnswerResult): string[] {
  if (surface !== 'chatgpt') return [];
  return unique((result.search_results ?? []).filter((r) => r.domain).map((r) => normDomain(r.domain)));
}

/** Names that look like brands, for spotting brands missing from brands.csv. */
export function candidateNames(surface: string, result: AnswerResult, text: string): string[] {
  const names: Array<string | null | undefined> = [];
  if (surface === 'chatgpt') {
    for (const entity of result.brand_entities ?? []) names.push(entity.title ?? '');
    for (const item of result.items ?? []) {
      if (item.type === 'chat_gpt_local_businesses')
        for (const x of item.items ?? []) names.push(x.title ?? '');
    }
  }
  for (const match of text.matchAll(BOLD)) names.push(match[1]);
  for (const line of splitLines(text)) {
    // first column of markdown tables
    if (line.startsWith('|') && !TABLE_RULE.test(line)) {
      const cell = strip(stripChars(strip(stripChars(line, '|').split('|')[0] ?? ''), '*'));
      if (!TABLE_HEADINGS.has(cell.toLowerCase())) names.push(cell);
    }
  }
  const cleaned = names
    .filter((n): n is string => !!n)
    .map((n) => strip(htmlUnescape(n).replaceAll('\\', '')));
  return unique(cleaned.filter(looksLikeName));
}

export interface Matcher {
  readonly brand: string;
  readonly patterns: readonly RegExp[];
}

const escapeRegExp = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** One matcher per brand row, grouped by category: the brand and its aliases as whole words. */
export function buildMatchers(brandRows: readonly BrandRow[]): Map<string, Matcher[]> {
  const byCategory = new Map<string, Matcher[]>();
  for (const row of brandRows) {
    const brand = row.brand ?? '';
    const aliases = [brand, ...(row.aliases || '').split('|').filter((alias) => strip(alias))];
    const flags = strip(row.match_case || 'no').toLowerCase() === 'yes' ? 'u' : 'iu';
    const patterns = aliases.map(
      (alias) => new RegExp(`(?<!${PY_WORD})${escapeRegExp(strip(alias))}(?!${PY_WORD})`, flags),
    );
    const category = row.category ?? '';
    byCategory.set(category, [...(byCategory.get(category) ?? []), { brand, patterns }]);
  }
  return byCategory;
}

/** Brands named in the text, in the order they first appear. */
export function findBrands(text: string, matchers: readonly Matcher[]): string[] {
  const hits: Array<[number, string]> = [];
  for (const { brand, patterns } of matchers) {
    const positions = patterns.flatMap((pattern) => {
      const match = pattern.exec(text);
      return match ? [match.index] : [];
    });
    if (positions.length > 0) hits.push([Math.min(...positions), brand]);
  }
  hits.sort((a, b) => a[0] - b[0] || compareCodePoints(a[1], b[1]));
  return hits.map(([, brand]) => brand);
}

export function jaccard(a: readonly string[], b: readonly string[]): number {
  const x = new Set(a);
  const y = new Set(b);
  const union = new Set([...x, ...y]);
  if (union.size === 0) return 1.0;
  return [...x].filter((item) => y.has(item)).length / union.size;
}

/** `Counter(...).most_common()`: counts each item once per list, ties in first-seen order. */
export function mostCommon(lists: readonly (readonly string[])[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const list of lists) for (const item of new Set(list)) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

export const RESULT_FIELDS = [
  'prompt_id',
  'category',
  'language',
  'prompt',
  'surface',
  'run',
  'status',
  'message',
  'captured_at',
  'model',
  'answer_present',
  'answer_chars',
  'brand_count',
  'first_brand',
  'brands',
  'cited_count',
  'cited_sources',
  'searched_domains',
  'fan_out_queries',
  'names_not_in_brand_list',
  'answer_start',
  'task_id',
  'file',
] as const;

export const SUMMARY_FIELDS = [
  'prompt_id',
  'category',
  'language',
  'prompt',
  'surface',
  'runs_ok',
  'answers_present',
  'runs_with_sources',
  'brand_consistency',
  'brands_by_frequency',
  'sources_by_frequency',
  'names_to_review',
] as const;

export const OVERVIEW_FIELDS = [
  'surface',
  'tasks',
  'collected',
  'failed',
  'answer_present_pct',
  'answers_with_sources_pct',
  'avg_brands_per_answer',
  'avg_brand_consistency',
  'models_seen',
  'cost_usd',
] as const;

/** One row of results.csv. Rows of tasks that were not collected leave the answer fields empty. */
export interface ResultRow extends CsvRow {
  readonly prompt_id: string;
  readonly surface: string;
  readonly run: number;
  readonly status: string;
  readonly brands?: string;
  readonly brand_count?: number;
  readonly cited_sources?: string;
  readonly cited_count?: number;
  readonly names_not_in_brand_list?: string;
  readonly answer_present?: string;
  readonly model?: string;
}

export interface Report {
  readonly results: ResultRow[];
  readonly summary: CsvRow[];
  readonly overview: CsvRow[];
}

export interface ReportInput {
  readonly tasks: readonly TaskRecord[];
  readonly prompts: readonly PromptRow[];
  readonly brands: readonly BrandRow[];
  /** Reads a saved answer by its file name in the run's raw/ folder. */
  readonly readAnswer: (file: string) => SavedTask;
}

const splitList = (value: string | undefined) => (value ?? '').split('; ').filter((item) => item !== '');
const frequencies = (counts: Array<[string, number]>, n: number) =>
  counts.map(([item, count]) => `${item} (${count}/${n})`).join('; ');

export function buildReport({ tasks, prompts, brands, readAnswer }: ReportInput): Report {
  const promptsById = new Map(prompts.map((p) => [p.id ?? '', p]));
  const matchers = buildMatchers(brands);

  const results: ResultRow[] = tasks.map((t) => {
    const p = promptsById.get(t.prompt_id);
    const base = {
      prompt_id: t.prompt_id,
      category: p?.category ?? '',
      language: p?.language ?? '',
      prompt: p?.prompt ?? '',
      surface: t.surface,
      run: t.run,
      task_id: t.task_id,
      status: t.status,
      message: t.message ?? '',
    };
    if (t.status !== 'done' || !t.file) return base;

    const task = readAnswer(t.file);
    const result: AnswerResult = (task.result && task.result.length > 0 ? task.result[0] : {}) ?? {};
    const text = answerText(t.surface, result);
    const categoryMatchers = matchers.get(p?.category ?? '') ?? [];
    const found = findBrands(text, categoryMatchers);
    const knownLower = new Set(categoryMatchers.map(({ brand }) => brand.toLowerCase()));
    const newNames = candidateNames(t.surface, result, text).filter(
      (name) => findBrands(name, categoryMatchers).length === 0 && !knownLower.has(name.toLowerCase()),
    );
    const cited = citations(t.surface, result);
    return {
      ...base,
      captured_at: result.datetime ?? '',
      model: result.model ?? '',
      answer_present: strip(text) ? 'yes' : 'no',
      answer_chars: pyLen(text),
      brands: found.join('; '),
      brand_count: found.length,
      first_brand: found[0] ?? '',
      cited_sources: cited.join('; '),
      cited_count: cited.length,
      searched_domains: searchedDomains(t.surface, result).join('; '),
      fan_out_queries: (result.fan_out_queries ?? []).join('; '),
      names_not_in_brand_list: newNames.join('; '),
      answer_start: head(collapseWhitespace(text), 300),
      file: t.file,
    };
  });

  // One row per prompt x surface: how often each brand and source appeared across the runs.
  const groups = new Map<string, { promptId: string; surface: string; rows: ResultRow[] }>();
  for (const row of results) {
    const key = `${row.prompt_id}\u0000${row.surface}`;
    const group = groups.get(key) ?? { promptId: row.prompt_id, surface: row.surface, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const ordered = [...groups.values()].sort(
    (a, b) => compareCodePoints(a.promptId, b.promptId) || compareCodePoints(a.surface, b.surface),
  );
  const summary: CsvRow[] = ordered.map(({ promptId, surface, rows }) => {
    const ok = rows.filter((r) => r.status === 'done');
    const answered = ok.filter((r) => r.answer_present === 'yes');
    const n = answered.length;
    const brandSets = answered.map((r) => splitList(r.brands));
    const pairs: Array<[string[], string[]]> = [];
    brandSets.forEach((a, i) => brandSets.slice(i + 1).forEach((b) => pairs.push([a, b])));
    const p = promptsById.get(promptId);
    return {
      prompt_id: promptId,
      category: p?.category ?? '',
      language: p?.language ?? '',
      prompt: p?.prompt ?? '',
      surface,
      runs_ok: `${ok.length}/${rows.length}`,
      answers_present: ok.length > 0 ? `${n}/${ok.length}` : '0/0',
      runs_with_sources: n > 0 ? `${answered.filter((r) => r.cited_count).length}/${n}` : '',
      brand_consistency:
        pairs.length > 0 ? pyFixed(pySum(pairs.map(([a, b]) => jaccard(a, b))) / pairs.length, 2) : '',
      brands_by_frequency: frequencies(mostCommon(brandSets), n),
      sources_by_frequency: frequencies(
        mostCommon(answered.map((r) => splitList(r.cited_sources))).slice(0, 10),
        n,
      ),
      names_to_review: frequencies(
        mostCommon(answered.map((r) => splitList(r.names_not_in_brand_list))).slice(0, 10),
        n,
      ),
    };
  });

  // One row per surface: is the data usable?
  const overview: CsvRow[] = [];
  for (const surface of ENGINES) {
    const rows = results.filter((r) => r.surface === surface);
    if (rows.length === 0) continue;
    const ok = rows.filter((r) => r.status === 'done');
    const answered = ok.filter((r) => r.answer_present === 'yes');
    const consistency = summary
      .filter((s) => s.surface === surface && s.brand_consistency)
      .map((s) => Number(s.brand_consistency));
    const withSources = answered.filter((r) => r.cited_count).length;
    overview.push({
      surface,
      tasks: rows.length,
      collected: ok.length,
      failed: rows.length - ok.length,
      answer_present_pct: ok.length > 0 ? `${pyFixed((100 * answered.length) / ok.length, 0)}%` : '',
      answers_with_sources_pct:
        answered.length > 0 ? `${pyFixed((100 * withSources) / answered.length, 0)}%` : '',
      avg_brands_per_answer:
        answered.length > 0
          ? pyFixed(pySum(answered.map((r) => r.brand_count ?? 0)) / answered.length, 1)
          : '',
      avg_brand_consistency:
        consistency.length > 0 ? pyFixed(pySum(consistency) / consistency.length, 2) : '',
      models_seen: unique(answered.map((r) => r.model ?? '').filter((model) => model))
        .sort(compareCodePoints)
        .join('; '),
      cost_usd: pyFixed(pySum(tasks.filter((t) => t.surface === surface).map((t) => t.cost || 0)), 4),
    });
  }

  return { results, summary, overview };
}

/** The overview lines `run_test.py report` prints. */
export function overviewLines(overview: readonly CsvRow[]): string[] {
  const pad = (value: CsvValue, width: number) => String(value ?? '').padStart(width);
  return overview.map(
    (o) =>
      `  ${String(o.surface).padEnd(12)} collected ${o.collected}/${o.tasks}  answers ${pad(o.answer_present_pct, 4)}  ` +
      `with sources ${pad(o.answers_with_sources_pct, 4)}  brands/answer ${pad(o.avg_brands_per_answer, 4)}  ` +
      `consistency ${pad(o.avg_brand_consistency, 4)}  cost $${o.cost_usd}`,
  );
}

/**
 * Testing instruction 1: every prompt has 3 of 3 runs on every engine, or a recorded error.
 * `expected` lists the prompt and engine pairs the plan posted, so a pair with no task at all
 * shows up too. Returns one line per pair that falls short, naming its errors.
 */
export function completenessProblems(
  results: readonly ResultRow[],
  expected: ReadonlyArray<{ readonly promptId: string; readonly engine: string }>,
  runsPerEngine: number,
): string[] {
  const byKey = new Map<string, ResultRow[]>();
  for (const row of results) {
    const key = `${row.prompt_id} ${row.surface}`;
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  const problems: string[] = [];
  for (const key of new Set(expected.map(({ promptId, engine }) => `${promptId} ${engine}`))) {
    const rows = byKey.get(key) ?? [];
    const done = rows.filter((r) => r.status === 'done').length;
    if (done >= runsPerEngine) continue;
    const errors = rows
      .filter((r) => r.status !== 'done')
      .map((r) => `r${r.run} ${r.status}${r.message ? `: ${String(r.message)}` : ''}`);
    problems.push(
      `${key}: ${done}/${runsPerEngine} runs collected (${errors.join('; ') || 'no task recorded'})`,
    );
  }
  return problems;
}
