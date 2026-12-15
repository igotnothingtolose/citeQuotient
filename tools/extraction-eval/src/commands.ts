import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  createExtractionModel,
  EXTRACTION_MODELS,
  type ExtractionModelId,
  type LanguageModel,
} from '@cq/extraction';
import { REPO_ROOT } from '@cq/fixture-tools';
import { toCsv } from '@cq/week1/csv';
import { BRAND_SHEET_FIELDS, brandSheet, SENTIMENT_SHEET_FIELDS, sentimentSample } from './labels';
import { readLiveData, type LiveData } from './live';
import { accuracyReport, evaluate, MODEL_TITLES } from './report';
import { pickForReview, reviewPage } from './review';
import {
  appendRun,
  injectionFile,
  readInjection,
  readRun,
  runFile,
  runInjection,
  runModel,
  RUNS_DIR,
  writeInjection,
  type RunnerOptions,
} from './run';
import { EvalSet } from './set';
import { LABELS_DIR, REAL_DIR } from './stored';

export const REPORT_FILE = path.join(REPO_ROOT, 'docs', 'data', 'extraction-accuracy.md');
export const SHEETS_DIR = path.join(REPO_ROOT, '.data', 'labelling');
export const REVIEW_FILE = path.join(REPO_ROOT, '.data', 'extraction-review', 'index.html');

export interface Deps {
  readonly set?: EvalSet;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly log?: (line: string) => void;
  readonly runsDir?: string;
  readonly labelsDir?: string;
  readonly reportFile?: string;
  readonly live?: LiveData;
  /** For tests: the model to run instead of a real one. */
  readonly model?: LanguageModel;
  readonly runner?: Omit<RunnerOptions, 'model' | 'log'>;
  readonly random?: () => number;
  /** Asks before spending credit, as step 02's commands do; the answer must be "yes". */
  readonly confirm?: (question: string) => Promise<boolean>;
}

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

// ---------------------------------------------------------------------------------------------
// pnpm extraction:sheets
// ---------------------------------------------------------------------------------------------

/** Writes the two labelling sheets and a page to read the answers on, into the gitignored .data/. */
export async function sheetsCommand(argv: readonly string[], deps: Deps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const { values } = parseArgs({ args: [...argv], options: { out: { type: 'string' } } });
  const out = values.out ? path.resolve(values.out) : SHEETS_DIR;
  const set = deps.set ?? new EvalSet();
  const aliasStage = await set.aliasStage();
  const brands = brandSheet(set.answers, aliasStage);
  const sentiment = sentimentSample(set.answers, aliasStage);
  write(path.join(out, 'brand-labels.csv'), toCsv(brands, BRAND_SHEET_FIELDS));
  write(path.join(out, 'sentiment-labels.csv'), toCsv(sentiment, SENTIMENT_SHEET_FIELDS));
  write(
    path.join(out, 'answers.html'),
    reviewPage(
      'Labelling: the 360 stored answers',
      'The brands.csv matches are marked; brand-labels.csv has them pre-filled in order.',
      set.answers.flatMap((answer) => {
        const extraction = aliasStage.get(answer.id);
        return extraction ? [{ answer, extraction }] : [];
      }),
    ),
  );
  log(`Wrote ${brands.length} answers to ${path.join(out, 'brand-labels.csv')}`);
  log(`Wrote ${sentiment.length} brand mentions to ${path.join(out, 'sentiment-labels.csv')}`);
  log(`Read the answers in ${path.join(out, 'answers.html')}`);
  log(
    'When done: save them as fixtures/labels/brands.csv and fixtures/labels/sentiment.csv, run `pnpm fixtures:manifest`, then `pnpm extraction:eval --score` (tools/extraction-eval/README.md).',
  );
  return 0;
}

// ---------------------------------------------------------------------------------------------
// pnpm extraction:eval
// ---------------------------------------------------------------------------------------------

const EVAL_USAGE = `pnpm extraction:eval --model haiku-5.5|gemini-2.5-flash-lite [--answers <id,...>] [--limit <n>] [--concurrency <n>]
    Asks the model about the stored answers it has not been asked about yet (real time, so latency
    is measured), runs the injection check once, then writes docs/data/extraction-accuracy.md.
    Spends API credit: founders only, with the key in this shell (ANTHROPIC_API_KEY or GEMINI_API_KEY).
pnpm extraction:eval --score
    Writes the report again from the stored runs and the labels in fixtures/labels/. No model calls.`;

const isModel = (value: string | undefined): value is ExtractionModelId =>
  (EXTRACTION_MODELS as readonly string[]).includes(value ?? '');

/** The estimate printed before a run: the readiness report measured $0.00036–0.0004 per answer. */
const ESTIMATE_MICROS = 400;

export async function evalCommand(argv: readonly string[], deps: Deps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const { values } = parseArgs({
    args: [...argv],
    options: {
      model: { type: 'string' },
      score: { type: 'boolean' },
      answers: { type: 'string' },
      limit: { type: 'string' },
      concurrency: { type: 'string' },
    },
  });
  if (!values.score && values.model === undefined) {
    log(EVAL_USAGE);
    return 2;
  }
  if (values.model !== undefined && !isModel(values.model)) {
    log(`Unknown model "${values.model}": use haiku-5.5 or gemini-2.5-flash-lite.`);
    return 2;
  }
  const set = deps.set ?? new EvalSet();
  const runsDir = deps.runsDir ?? RUNS_DIR;

  if (isModel(values.model)) {
    const id = values.model;
    const env = deps.env ?? process.env;
    const model =
      deps.model ??
      createExtractionModel(id, { anthropicApiKey: env.ANTHROPIC_API_KEY, geminiApiKey: env.GEMINI_API_KEY });
    if (!model) {
      log(
        `No key for ${MODEL_TITLES[id]}: set ${id === 'haiku-5.5' ? 'ANTHROPIC_API_KEY' : 'GEMINI_API_KEY'} in this shell first (founders only; never in a file or a chat).`,
      );
      return 1;
    }
    const file = runFile(id, runsDir);
    const done = new Set(readRun(file).map((line) => line.answer_id));
    let ids = values.answers
      ? values.answers.split(',').map((answer) => set.answer(answer.trim()).id)
      : set.answers.map((answer) => answer.id);
    ids = ids.filter((answer) => !done.has(answer));
    if (values.limit !== undefined) ids = ids.slice(0, Number(values.limit));
    const question = `Ask ${MODEL_TITLES[id]} about ${ids.length} answers in real time (${done.size} already in ${path.relative(REPO_ROOT, file)}), about $${((ids.length * ESTIMATE_MICROS) / 1_000_000).toFixed(2)} of API credit? Type yes to continue: `;
    if (ids.length > 0 && !(await (deps.confirm ?? (() => Promise.resolve(false)))(question))) {
      log('Nothing asked.');
      return 1;
    }
    const result = await runModel(set, ids, done, (line) => appendRun(file, line), {
      model,
      log,
      ...(values.concurrency === undefined ? {} : { concurrency: Number(values.concurrency) }),
      ...deps.runner,
    });
    log(
      `${result.ran} answers asked, ${result.gaveUp.length} gave up (run the same command again to retry them).`,
    );
    const injection = injectionFile(id, runsDir);
    if (!readInjection(injection)) {
      writeInjection(injection, await runInjection(model, deps.runner?.now));
      log(`Injection check written to ${path.relative(REPO_ROOT, injection)}.`);
    }
  }

  const evaluation = await evaluate(set, {
    labelsDir: deps.labelsDir ?? LABELS_DIR,
    runsDir,
    live: deps.live ?? readLiveData(REAL_DIR),
  });
  const reportFile = deps.reportFile ?? REPORT_FILE;
  write(reportFile, accuracyReport(evaluation));
  log(`Report written to ${path.relative(REPO_ROOT, reportFile)}.`);
  const problems = evaluation.models.flatMap((model) => model.phrases.problems);
  if (problems.length > 0) {
    log(
      `Verbatim check failed: ${problems.length} kept phrases do not appear word for word (see the report).`,
    );
    return 1;
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// pnpm extraction:review
// ---------------------------------------------------------------------------------------------

const REVIEW_USAGE = `pnpm extraction:review [--model haiku-5.5|gemini-2.5-flash-lite | --alias] [--sample <n>] [--seed <n>] [--answers <id,...>] [--all] [--out <file>]
    Writes a page with answers next to their extraction to .data/extraction-review/index.html.
    By default 10 random answers, at least 3 in Hindi or Hinglish, from the first model with a run.`;

export async function reviewCommand(argv: readonly string[], deps: Deps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const { values } = parseArgs({
    args: [...argv],
    options: {
      model: { type: 'string' },
      alias: { type: 'boolean' },
      sample: { type: 'string' },
      seed: { type: 'string' },
      answers: { type: 'string' },
      all: { type: 'boolean' },
      out: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    log(REVIEW_USAGE);
    return 0;
  }
  if (values.model !== undefined && !isModel(values.model)) {
    log(`Unknown model "${values.model}": use haiku-5.5 or gemini-2.5-flash-lite.`);
    return 2;
  }
  const set = deps.set ?? new EvalSet();
  const runsDir = deps.runsDir ?? RUNS_DIR;
  const candidates = values.model !== undefined ? [values.model] : values.alias ? [] : [...EXTRACTION_MODELS];
  const chosen = candidates.find((id) => readRun(runFile(id, runsDir)).length > 0);
  if (values.model !== undefined && chosen === undefined) {
    log(
      `${MODEL_TITLES[values.model]} has no run yet: \`pnpm extraction:eval --model ${values.model}\` first (founders only).`,
    );
    return 1;
  }
  const extractions = chosen ? set.fromRun(readRun(runFile(chosen, runsDir))) : await set.aliasStage();

  const seed =
    values.seed === undefined ? Math.floor((deps.random ?? Math.random)() * 1_000_000) : Number(values.seed);
  const answers = values.all
    ? set.answers
    : values.answers
      ? values.answers.split(',').map((id) => set.answer(id.trim()))
      : pickForReview(
          set.answers.filter((answer) => extractions.has(answer.id)),
          Number(values.sample ?? 10),
          seed,
        );
  const items = answers.flatMap((answer) => {
    const extraction = extractions.get(answer.id);
    return extraction ? [{ answer, extraction }] : [];
  });
  const source = chosen
    ? `${MODEL_TITLES[chosen]} (tools/extraction-eval/runs/${chosen}.jsonl)`
    : 'the alias stage alone (no model run yet)';
  const out = values.out ? path.resolve(values.out) : REVIEW_FILE;
  write(
    out,
    reviewPage(
      `Extraction review: ${items.length} answers`,
      `Extractions from ${source}.${values.all || values.answers ? '' : ` Random sample, seed ${seed} (--seed ${seed} shows the same answers again).`}`,
      items,
    ),
  );
  log(`Wrote ${items.length} answers from ${source} to ${out}; open it in a browser.`);
  return 0;
}
