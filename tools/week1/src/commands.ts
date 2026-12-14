/**
 * `pnpm week1 <test> <command>`: the step 02 commands. Everything outside the process (the
 * network, the clock, the terminal, the folders) is passed in, so tests run every command with
 * fakes and never reach DataForSEO.
 */
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ENGINES, RUNS_PER_CHECK } from '@cq/core';
import { DataForSeoApi } from './api';
import {
  compareSides,
  comparisonCsv,
  comparisonMarkdown,
  gate1,
  gate1Markdown,
  GATE1_FIELDS,
  gate1Rows,
  type Gate1Result,
  type Gate1Review,
  type LiveChecks,
  type Side,
} from './compare';
import { toCsv } from './csv';
import { dollars } from './engines';
import {
  auditQuestionRows,
  brandRows,
  FIXTURE_DIR,
  indianPromptRows,
  repeatPrompts,
  usUkPromptRows,
} from './inputs';
import { marketPrompts, planTasks, tagOf, type PlannedTask } from './plan';
import {
  answerText,
  buildReport,
  completenessProblems,
  overviewLines,
  OVERVIEW_FIELDS,
  RESULT_FIELDS,
  SUMMARY_FIELDS,
  type AnswerResult,
  type PromptRow,
  type Report,
  type SavedTask,
  type TaskRecord,
} from './report';
import { redact, RunFolder } from './runs';
import { collectAnswers, planSummary, postPlan, statusLines, type Clock } from './tasks';
import {
  AUDIT_BRAND,
  checkReceiver,
  pingbackUrl,
  receiverReader,
  storedBaseline,
  summaryRows,
  TIMING_FIELDS,
  TIMING_SUMMARY_FIELDS,
  timingMarkdown,
  timingRows,
  timingSummary,
  watchTiming,
  type TimingRun,
  type TimingTask,
} from './timing';

export interface CliDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: typeof fetch;
  readonly log: (line: string) => void;
  readonly confirm: (question: string) => Promise<boolean>;
  readonly clock: Clock;
  /** Where run folders go: tools/week1/runs, which git ignores. */
  readonly runsDir: string;
  /** Where the committed summaries go: docs/data. */
  readonly docsDataDir: string;
}

export const USAGE = `Step 02 week-1 data validation (docs/roadmap/step-02-week1-data-validation.md).
Only post and timing run spend DataForSEO credit; each shows the count, cost and balance and asks for "yes".

The 4-week repeat (section 4.1), the Hindi code test (4.4) and the mobile test (4.5):
  pnpm week1 repeat|hindi|mobile plan      the tasks and their cost; no API call (repeat needs --week N)
  pnpm week1 repeat|hindi|mobile post      post them (standard queue)
  pnpm week1 repeat|hindi|mobile fetch     collect the answers (free; waits up to --max-wait minutes, default 90)
  pnpm week1 repeat|hindi|mobile report    results.csv, summary.csv, surface_overview.csv; hindi and mobile
                                           also compare with the stored 4 Dec answers; summaries are copied
                                           to docs/data/ for committing
  pnpm week1 repeat|hindi|mobile status    tasks per engine and status
  pnpm week1 hindi languages               whether each engine lists the Hindi code (free; checked before posting)

The audit timing test (section 4.3):
  pnpm week1 timing plan     --run N                      the 300 priority tasks and their cost; no API call
  pnpm week1 timing run      --run N --pingback-host URL  check the receiver, post, watch, report
  pnpm week1 timing watch    --run N --pingback-host URL  keep watching a run that was interrupted
  pnpm week1 timing report   --run N                      timing.csv, timing_summary.csv, timing.md, and the
                                                          summaries copied to docs/data/timing/run-N/
  pnpm week1 timing baseline                              the stored 4 Dec standard-queue times

The Gate 1 live-check comparison (section 4.6):
  pnpm week1 gate1 compare                                the stored answers against live_checks.json:
                                                          the readiness review's figures
  pnpm week1 gate1 compare --week N --live FILE           repeat week N against a new live check, beside
                                                          the review's figures; --tolerance POINTS judges
                                                          them (decision D3)
  pnpm week1 gate1 plan|post|fetch|report --week N        only for a live check on a day with no repeat
                                                          post: capture the 6 prompts (72 tasks), then
                                                          compare with --capture

Options: --sandbox (DataForSEO's free Sandbox, dummy answers), --yes (skip the "yes" question),
--resume (post only what a failed post left out), --poll SECONDS (repeat 60, timing 5),
--sweep SECONDS (timing 30), --max-wait MINUTES (repeat 90, timing 20), --tolerance POINTS and
--capture (gate1 compare).
Credentials: DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in the environment; the timing test also
needs PINGBACK_SECRET and TEST_ROUTES_TOKEN, the values set on the pingback service.`;

// ---------------------------------------------------------------------------------------------
// The plans
// ---------------------------------------------------------------------------------------------

/** The 4-week repeat's tasks: 50 prompts x 4 engines x 3 runs, country level, en, desktop, standard queue. */
export function repeatPlan(): PlannedTask[] {
  return planTasks(repeatPrompts(), { languageCode: 'en', queue: 'standard', device: 'desktop' });
}

/**
 * The Hindi code test's tasks (section 4.4): the 12 Hindi and Hinglish prompts x 4 engines x 3
 * runs, asked as the stored 4 Dec run asked them but with the Hindi language code.
 */
export function hindiPlan(): PlannedTask[] {
  const rows = indianPromptRows().filter((row) => row.language !== 'en');
  return planTasks(marketPrompts(rows, 'IN'), {
    languageCode: 'hi',
    queue: 'standard',
    location: 'as-stored',
  });
}

/**
 * The mobile test's tasks (section 4.5): the 30 Indian prompts x AI Overviews and AI Mode x 3
 * runs, asked as the stored 4 Dec run asked them but on mobile.
 */
export function mobilePlan(): PlannedTask[] {
  return planTasks(marketPrompts(indianPromptRows(), 'IN'), {
    engines: ['ai_overview', 'ai_mode'],
    languageCode: 'en',
    queue: 'standard',
    device: 'mobile',
    location: 'as-stored',
  });
}

/** The stored live check (`live_checks.json`): its 6 prompts are the ones Gate 1 checks again. */
const storedLiveChecks = () =>
  JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'live_checks.json'), 'utf8')) as LiveChecks;

/**
 * The Gate 1 capture's tasks (section 4.6), for a live check on a day with no repeat post: the 6
 * live-checked prompts x 4 engines x 3 runs, asked as the repeat asks them (S02-04).
 */
export function gate1Plan(): PlannedTask[] {
  const checked = new Set(Object.keys(storedLiveChecks().checks));
  const rows = indianPromptRows().filter((row) => checked.has(row.id ?? ''));
  return planTasks(marketPrompts(rows, 'IN'), { languageCode: 'en', queue: 'standard', device: 'desktop' });
}

/**
 * The audit timing test's tasks (section 4.3): the 25 audit questions x 4 engines x 3 runs on the
 * priority queue, in India at country level, en, desktop, with the pingback URL when given.
 */
export function timingPlan(pingback?: string): PlannedTask[] {
  return planTasks(marketPrompts(auditQuestionRows()), {
    languageCode: 'en',
    queue: 'priority',
    device: 'desktop',
    pingbackUrl: pingback,
  });
}

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

export function reportFolder(folder: RunFolder, prompts: readonly PromptRow[]): Report {
  return buildReport({
    tasks: folder.loadTasks(),
    prompts,
    brands: brandRows(),
    readAnswer: (file) => folder.readAnswer(file),
  });
}

export function writeReport(folder: RunFolder, report: Report): string[] {
  return [
    folder.writeFile('results.csv', toCsv(report.results, RESULT_FIELDS)),
    folder.writeFile('summary.csv', toCsv(report.summary, SUMMARY_FIELDS)),
    folder.writeFile('surface_overview.csv', toCsv(report.overview, OVERVIEW_FIELDS)),
  ];
}

/** Copies a run's committed files to a folder under docs/data and says so. */
function copyForCommit(folder: RunFolder, target: string, names: readonly string[]): string {
  mkdirSync(target, { recursive: true });
  for (const name of names) copyFileSync(path.join(folder.dir, name), path.join(target, name));
  return `${target}/ (${names.join(', ')}: commit these)`;
}

/** Each collected answer's text by tag (prompt|engine|run), for the script comparison. */
function answerTexts(
  tasks: readonly TaskRecord[],
  readAnswer: (file: string) => SavedTask,
): Map<string, string> {
  const texts = new Map<string, string>();
  for (const task of tasks) {
    if (task.status !== 'done' || !task.file) continue;
    const saved = readAnswer(task.file);
    const result: AnswerResult = (saved.result && saved.result.length > 0 ? saved.result[0] : {}) ?? {};
    texts.set(`${task.prompt_id}|${task.surface}|${task.run}`, answerText(task.surface, result));
  }
  return texts;
}

/** The stored 4 Dec run's tasks, read straight from the fixtures (never written to). */
const storedTasks = () =>
  JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'tasks.json'), 'utf8')) as TaskRecord[];

/** The stored 4 Dec run with its report, the baseline of the Hindi, mobile and Gate 1 comparisons. */
function storedRun() {
  const tasks = storedTasks();
  const readAnswer = (file: string) =>
    JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'raw', file), 'utf8')) as SavedTask;
  const report = buildReport({ tasks, prompts: indianPromptRows(), brands: brandRows(), readAnswer });
  return { tasks, readAnswer, report };
}

/** Three answers for testing instruction 4's side-by-side reading: Hindi, Hinglish and Hindi prompts on three engines. */
export const SIDE_BY_SIDE = ['A10|chatgpt|1', 'B07|gemini|1', 'C10|ai_mode|1'] as const;

function sideBySide(prompts: readonly PromptRow[], hindi: Side, english: Side): string {
  const answer = (text: string | undefined) =>
    text === undefined ? '(no answer collected)' : text || '(empty)';
  return [
    '# Hindi code against en: three answers side by side (testing instruction 4)',
    '',
    'Answer text stays in this run folder: it is never committed.',
    '',
    ...SIDE_BY_SIDE.flatMap((tag) => {
      const [id] = tag.split('|');
      return [
        `## ${tag}: ${prompts.find((p) => p.id === id)?.prompt ?? ''}`,
        '',
        '### language_code hi',
        '',
        answer(hindi.texts.get(tag)),
        '',
        '### language_code en (stored 4 Dec answer)',
        '',
        answer(english.texts.get(tag)),
        '',
      ];
    }),
  ].join('\n');
}

/** The Hindi or mobile comparison with the stored answers: writes it, and returns the files to commit. */
function writeComparison(kind: 'hindi' | 'mobile', folder: RunFolder, report: Report): string[] {
  const stored = storedRun();
  const hindi = kind === 'hindi';
  const labels: [string, string] = hindi ? ['hi', 'en'] : ['mobile', 'desktop'];
  const variant: Side = {
    results: report.results,
    texts: answerTexts(folder.loadTasks(), (file) => folder.readAnswer(file)),
  };
  const baseline: Side = {
    results: stored.report.results,
    texts: answerTexts(stored.tasks, stored.readAnswer),
  };
  const rows = compareSides(variant, baseline, hindi);
  const csv = comparisonCsv(rows, labels, hindi);
  const markdown = comparisonMarkdown(
    hindi
      ? 'Hindi language code against en (section 4.4)'
      : 'Google engines on mobile against desktop (section 4.5)',
    hindi
      ? 'The 12 Hindi and Hinglish prompts with language_code hi, against the stored 4 Dec answers with en. Everything else as the stored run asked: same prompts, locations and queue.'
      : 'The 30 Indian prompts on mobile, against the stored 4 Dec desktop answers. Everything else as the stored run asked: same prompts, locations, language and queue.',
    rows,
    labels,
    hindi,
  );
  folder.writeFile(`${kind}_comparison.csv`, toCsv(csv.rows, csv.fields));
  folder.writeFile(`${kind}_comparison.md`, markdown);
  if (hindi) folder.writeFile('side_by_side.md', sideBySide(indianPromptRows(), variant, baseline));
  return [`${kind}_comparison.csv`, `${kind}_comparison.md`];
}

const TIMING_RUN_FILE = 'timing_run.json';

/** Writes a timing run's report files; returns its Markdown and the list of files written. */
export function writeTimingReport(folder: RunFolder, run: number, docsTarget: string | undefined): string[] {
  const tasks = folder.loadTasks() as TimingTask[];
  const info = JSON.parse(folder.readFile(TIMING_RUN_FILE) ?? '{}') as TimingRun;
  const planned = timingPlan();
  const summary = timingSummary(tasks, planned, info);
  const first = tasks
    .flatMap((t) => (t.submitted_at ? [t.submitted_at] : []))
    .sort()
    .at(0);
  const posted = first ? `, posted ${first.slice(0, 16).replace('T', ' ')} UTC` : '';
  const markdown = timingMarkdown(`Timing run ${run}: ${AUDIT_BRAND} audit${posted}`, summary, info, planned);
  const written = [
    folder.writeFile('timing.csv', toCsv(timingRows(tasks, info), TIMING_FIELDS)),
    folder.writeFile('timing_summary.csv', toCsv(summaryRows(summary), TIMING_SUMMARY_FIELDS)),
    folder.writeFile('timing.md', markdown),
  ];
  if (docsTarget) written.push(copyForCommit(folder, docsTarget, ['timing_summary.csv', 'timing.md']));
  return [markdown, `Wrote ${written.join(', ')}`];
}

// ---------------------------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------------------------

const OPTIONS = {
  week: { type: 'string' },
  run: { type: 'string' },
  'pingback-host': { type: 'string' },
  live: { type: 'string' },
  tolerance: { type: 'string' },
  capture: { type: 'boolean', default: false },
  sandbox: { type: 'boolean', default: false },
  yes: { type: 'boolean', default: false },
  resume: { type: 'boolean', default: false },
  poll: { type: 'string' },
  sweep: { type: 'string' },
  'max-wait': { type: 'string' },
  help: { type: 'boolean', default: false },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>['values'];

class UsageError extends Error {}

function positiveInteger(value: string | undefined, name: string): number {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) {
    throw new UsageError(`--${name} must be a whole number of 1 or more`);
  }
  return Number(value);
}

/** Values no run folder or printed line may hold: the DataForSEO password and the test tokens. */
const runSecrets = (env: NodeJS.ProcessEnv): string[] =>
  [env.DATAFORSEO_PASSWORD, env.PINGBACK_SECRET, env.TEST_ROUTES_TOKEN].flatMap((value) =>
    value?.trim() ? [value.trim()] : [],
  );

/** The timing test's receiver settings, refused before any network call when one is missing. */
function receiverSettings(host: string | undefined, env: NodeJS.ProcessEnv) {
  if (!host)
    throw new UsageError('--pingback-host is required: the pingback service on staging, https://...');
  const token = env.PINGBACK_SECRET?.trim();
  const testToken = env.TEST_ROUTES_TOKEN?.trim();
  if (!token || !testToken) {
    throw new Error(
      'Set PINGBACK_SECRET and TEST_ROUTES_TOKEN in this shell first, the same values as on the pingback service (read -rs keeps them off the screen).',
    );
  }
  pingbackUrl(host, token); // refuses an address that is not https
  return { host, token, testToken };
}

/** A standard-queue test: the repeat, the Hindi code test or the mobile test. */
interface StandardTest {
  readonly name: 'repeat' | 'hindi' | 'mobile' | 'gate1';
  readonly plan: () => PlannedTask[];
  /** The settings line `plan` prints after the count and cost. */
  readonly settings: string;
  readonly folder: RunFolder;
  /** The prompt rows its report needs. */
  readonly prompts: () => PromptRow[];
  /** Where its committed files go; undefined for the Sandbox. */
  readonly docsTarget: string | undefined;
  /** The options to repeat in the next command, e.g. " --week 1". */
  readonly args: string;
}

interface Context {
  readonly deps: CliDeps;
  readonly log: (line: string) => void;
  readonly values: Values;
  readonly api: () => DataForSeoApi;
}

/** Whether each engine lists the Hindi code; posting the Hindi test checks this first. */
async function hindiLanguageCheck({ api, log }: Context): Promise<boolean> {
  const client = api();
  let all = true;
  for (const engine of ENGINES) {
    const codes = await client.languages(engine);
    const listed = codes.includes('hi');
    all &&= listed;
    log(`  ${engine.padEnd(12)} ${listed ? 'lists hi' : `does not list hi (${codes.length} codes listed)`}`);
  }
  return all;
}

async function runStandard(
  test: StandardTest,
  command: string | undefined,
  context: Context,
): Promise<number> {
  const { deps, log, values, api } = context;
  const { folder } = test;
  switch (command) {
    case 'plan':
      for (const line of planSummary(test.plan())) log(line);
      log(test.settings);
      return 0;
    case 'languages':
      if (test.name !== 'hindi') break;
      log(
        (await hindiLanguageCheck(context))
          ? 'Every engine lists the Hindi code.'
          : 'Not every engine lists the Hindi code.',
      );
      return 0;
    case 'post':
      if (test.name === 'hindi' && !values.sandbox) {
        log('Checking that every engine lists the Hindi code (free) ...');
        if (!(await hindiLanguageCheck(context))) {
          throw new Error('Not every engine lists the Hindi code, so nothing was posted. See decision D13.');
        }
      }
      await postPlan(
        test.plan(),
        { api: api(), folder, confirm: deps.confirm, log, clock: deps.clock },
        { sandbox: values.sandbox, yes: values.yes, resume: values.resume },
      );
      log(`Next: pnpm week1 ${test.name} fetch${test.args}`);
      return 0;
    case 'fetch':
      await collectAnswers(
        { api: api(), folder, log, clock: deps.clock },
        {
          pollSeconds: positiveInteger(values.poll ?? '60', 'poll'),
          maxWaitMinutes: positiveInteger(values['max-wait'] ?? '90', 'max-wait'),
        },
      );
      return 0;
    case 'status':
      for (const line of statusLines(folder.loadTasks())) log(line);
      return 0;
    case 'report': {
      if (!folder.hasTasks()) throw new UsageError(`no tasks in ${folder.tasksPath}`);
      const report = reportFolder(folder, test.prompts());
      const written = writeReport(folder, report);
      log('\nSurface overview');
      for (const line of overviewLines(report.overview)) log(line);
      const committed = ['summary.csv', 'surface_overview.csv'];
      if (test.name === 'hindi' || test.name === 'mobile') {
        committed.push(...writeComparison(test.name, folder, report));
        log(`\n${folder.readFile(`${test.name}_comparison.md`) ?? ''}`);
      }
      if (test.docsTarget) written.push(copyForCommit(folder, test.docsTarget, committed));
      const problems = completenessProblems(report.results, test.plan(), RUNS_PER_CHECK);
      log(
        problems.length === 0
          ? `\nComplete: every prompt has ${RUNS_PER_CHECK} of ${RUNS_PER_CHECK} runs on every engine.`
          : `\n${problems.length} prompt and engine pairs are short of ${RUNS_PER_CHECK} runs:\n${problems.map((p) => `  ${p}`).join('\n')}`,
      );
      log(`\nWrote ${written.join(', ')}`);
      return 0;
    }
  }
  throw new UsageError(`unknown command "${command ?? ''}" for ${test.name}`);
}

function standardTest(
  name: string,
  values: Values,
  deps: CliDeps,
  secrets: readonly string[],
): StandardTest | undefined {
  const suffix = values.sandbox ? '-sandbox' : '';
  const docs = (...parts: string[]) => (values.sandbox ? undefined : path.join(deps.docsDataDir, ...parts));
  if (name === 'repeat') {
    const week = positiveInteger(values.week, 'week');
    const prompts = repeatPrompts();
    const markets = ['IN', 'US', 'UK'].map(
      (market) => `${market} ${prompts.filter((p) => p.market === market).length} prompts`,
    );
    return {
      name,
      plan: repeatPlan,
      settings: `Markets: ${markets.join(', ')}; country-level location codes; en; desktop; standard queue; ${RUNS_PER_CHECK} runs`,
      folder: new RunFolder(path.join(deps.runsDir, `repeat-week-${week}${suffix}`), secrets),
      prompts: () => [...indianPromptRows(), ...usUkPromptRows()],
      docsTarget: docs('repeat', `week-${week}`),
      args: ` --week ${week}${values.sandbox ? ' --sandbox' : ''}`,
    };
  }
  if (name === 'hindi' || name === 'mobile') {
    return {
      name,
      plan: name === 'hindi' ? hindiPlan : mobilePlan,
      settings:
        name === 'hindi'
          ? 'Prompts: the 12 Hindi and Hinglish prompts (A07-A10, B07-B10, C07-C10); language_code hi; all 4 engines; otherwise as the stored 4 Dec run (its locations, no device, standard queue); 3 runs'
          : 'Prompts: the 30 Indian prompts; AI Overviews and AI Mode on mobile; otherwise as the stored 4 Dec run (its locations, en, standard queue); 3 runs',
      folder: new RunFolder(path.join(deps.runsDir, `${name}${suffix}`), secrets),
      prompts: indianPromptRows,
      docsTarget: docs(name),
      args: values.sandbox ? ' --sandbox' : '',
    };
  }
  if (name === 'gate1') {
    const week = positiveInteger(values.week, 'week');
    return {
      name,
      plan: gate1Plan,
      settings: `Prompts: the ${Object.keys(storedLiveChecks().checks).length} live-checked prompts (${Object.keys(storedLiveChecks().checks).join(', ')}), asked as the repeat asks them: India 2356 on every engine, en, desktop, standard queue, ${RUNS_PER_CHECK} runs. Only for a live check on a day with no repeat post`,
      folder: new RunFolder(path.join(deps.runsDir, `gate1-capture-week-${week}${suffix}`), secrets),
      prompts: indianPromptRows,
      docsTarget: docs('gate1', `capture-week-${week}`),
      args: ` --week ${week}${values.sandbox ? ' --sandbox' : ''}`,
    };
  }
  return undefined;
}

async function runTiming(
  command: string | undefined,
  context: Context,
  secrets: readonly string[],
): Promise<number> {
  const { deps, log, values, api } = context;
  if (command === 'baseline') {
    log(storedBaseline(storedTasks()));
    return 0;
  }
  const run = positiveInteger(values.run, 'run');
  const folder = new RunFolder(
    path.join(deps.runsDir, `timing-run-${run}${values.sandbox ? '-sandbox' : ''}`),
    secrets,
  );
  const docsTarget = values.sandbox ? undefined : path.join(deps.docsDataDir, 'timing', `run-${run}`);
  switch (command) {
    case 'plan': {
      const plan = timingPlan();
      for (const line of planSummary(plan)) log(line);
      log(
        `Questions: ${new Set(plan.map((t) => t.promptId)).size} for ${AUDIT_BRAND} (discovery, comparison, problem, price, brand); India 2356; en; desktop; priority queue with pingbacks; ${RUNS_PER_CHECK} runs; the 4 calls sent together`,
      );
      log(
        `Straggler rule: at minute 6 each missing answer is re-requested in Live mode, ${dollars(40)} each (at most ${dollars(40 * plan.length)} if every answer were missing)`,
      );
      return 0;
    }
    case 'run':
    case 'watch': {
      const settings = receiverSettings(values['pingback-host'], deps.env);
      const client = api();
      const read = receiverReader(settings.host, settings.testToken, deps.fetch);
      const plan = timingPlan(pingbackUrl(settings.host, settings.token));
      const watchOptions = {
        pollSeconds: positiveInteger(values.poll ?? '5', 'poll'),
        sweepSeconds: positiveInteger(values.sweep ?? '30', 'sweep'),
        maxWaitSeconds: 60 * positiveInteger(values['max-wait'] ?? '20', 'max-wait'),
      };
      if (command === 'run') {
        log(`Checking the pingback receiver at ${new URL(settings.host).origin} ...`);
        const info = await checkReceiver(settings.host, settings.token, read, deps.fetch, deps.clock);
        log(
          `The receiver took a test pingback and listed it; its clock is ${String(info.clock_offset_seconds)} s from this machine's.`,
        );
        if (!folder.readFile(TIMING_RUN_FILE)) {
          folder.writeFile(TIMING_RUN_FILE, JSON.stringify(info, null, 2));
        }
        await postPlan(
          plan,
          { api: client, folder, confirm: deps.confirm, log, clock: deps.clock },
          { sandbox: values.sandbox, yes: values.yes, resume: values.resume, parallel: true },
        );
      }
      await watchTiming(
        {
          api: client,
          readPingbacks: read,
          folder,
          log,
          clock: deps.clock,
          bodies: new Map(plan.map((t) => [tagOf(t.promptId, t.engine, t.run), t.body])),
        },
        watchOptions,
      );
      for (const line of writeTimingReport(folder, run, docsTarget)) log(line);
      return 0;
    }
    case 'report':
      if (!folder.hasTasks()) throw new UsageError(`no tasks in ${folder.tasksPath}`);
      for (const line of writeTimingReport(folder, run, docsTarget)) log(line);
      return 0;
  }
  throw new UsageError(`unknown command "${command ?? ''}" for timing`);
}

/** D3's tolerance: how many percentage points below the review's figure a score may fall. */
function tolerancePoints(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) > 100) {
    throw new UsageError('--tolerance is in percentage points, a whole number from 0 to 100');
  }
  return Number(value);
}

/**
 * `gate1 compare`: without --week, the stored answers against the stored live_checks.json, which
 * must give the readiness review's figures (testing instruction 5). With --week N and --live, the
 * week's capture against the new live check (repeat week N, or with --capture the Gate 1 capture
 * of week N), beside the review's figures and, with --tolerance, judged by decision D3.
 */
function runGate1(command: string | undefined, context: Context, secrets: readonly string[]): number {
  const { deps, log, values } = context;
  if (command !== 'compare') throw new UsageError(`unknown command "${command ?? ''}" for gate1`);
  const storedLive = storedLiveChecks();
  const reviewFigures = () => {
    const { report } = storedRun();
    return gate1(report.summary, report.overview, storedLive);
  };
  let results: Gate1Result[];
  let live: LiveChecks;
  let answers: string;
  let folder: RunFolder;
  let target: string;
  let against: Gate1Review | undefined;
  if (values.week === undefined) {
    if (values.live !== undefined || values.tolerance !== undefined || values.capture) {
      throw new UsageError(
        '--live, --tolerance and --capture go with --week N: they read a week against a new live check',
      );
    }
    results = reviewFigures();
    live = storedLive;
    answers = 'the stored 4 Dec 2026 run';
    folder = new RunFolder(path.join(deps.runsDir, 'gate1-stored'), secrets);
    target = path.join(deps.docsDataDir, 'gate1', 'stored-2026-12-04');
  } else {
    const week = positiveInteger(values.week, 'week');
    if (!values.live)
      throw new UsageError('--live is required with --week: the new live check, live_checks_2.json');
    const points = values.tolerance === undefined ? undefined : tolerancePoints(values.tolerance);
    const captured = values.capture ? `gate1-capture-week-${week}` : `repeat-week-${week}`;
    folder = new RunFolder(path.join(deps.runsDir, captured), secrets);
    if (!folder.hasTasks()) throw new UsageError(`no tasks in ${folder.tasksPath}`);
    const report = reportFolder(folder, [...indianPromptRows(), ...usUkPromptRows()]);
    live = JSON.parse(readFileSync(path.resolve(values.live), 'utf8')) as LiveChecks;
    results = gate1(report.summary, report.overview, live);
    answers = values.capture ? `the Gate 1 capture of week ${week}` : `repeat week ${week}`;
    target = path.join(deps.docsDataDir, 'gate1', `week-${week}`);
    against = { review: reviewFigures(), ...(points === undefined ? {} : { points }) };
  }
  const markdown = gate1Markdown(`Gate 1 live-check comparison: ${answers}`, results, live, answers, against);
  folder.writeFile('gate1_comparison.csv', toCsv(gate1Rows(results), GATE1_FIELDS));
  folder.writeFile('gate1.md', markdown);
  log(markdown);
  log(`Wrote ${copyForCommit(folder, target, ['gate1_comparison.csv', 'gate1.md'])}`);
  return 0;
}

/** Runs one command; returns the process exit code. */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const secrets = runSecrets(deps.env);
  const log = (line: string) => deps.log(redact(line, secrets));
  try {
    const { values, positionals } = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true });
    const [test, command] = positionals;
    if (values.help || !test) {
      log(USAGE);
      return values.help ? 0 : 1;
    }
    const context: Context = {
      deps,
      log,
      values,
      api: () => DataForSeoApi.fromEnv(deps.env, values.sandbox, deps.fetch),
    };
    if (test === 'timing') return await runTiming(command, context, secrets);
    if (test === 'gate1' && command === 'compare') return runGate1(command, context, secrets);
    const standard = standardTest(test, values, deps, secrets);
    if (standard) return await runStandard(standard, command, context);
    throw new UsageError(`unknown test "${test}"`);
  } catch (error) {
    if (error instanceof UsageError) {
      log(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    log(error instanceof Error ? error.message : 'failed');
    return 1;
  }
}
