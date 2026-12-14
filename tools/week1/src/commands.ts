/**
 * `pnpm week1 <test> <command>`: the step 02 commands. Everything outside the process (the
 * network, the clock, the terminal, the folders) is passed in, so tests run every command with
 * fakes and never reach DataForSEO.
 */
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RUNS_PER_CHECK } from '@cq/core';
import { DataForSeoApi } from './api';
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
  buildReport,
  completenessProblems,
  overviewLines,
  OVERVIEW_FIELDS,
  RESULT_FIELDS,
  SUMMARY_FIELDS,
  type PromptRow,
  type Report,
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
Only post and run spend DataForSEO credit; each shows the count, cost and balance and asks for "yes".

The 4-week repeat (section 4.1):
  pnpm week1 repeat plan   --week N       the week's 600 tasks and their cost; no API call
  pnpm week1 repeat post   --week N       post them (standard queue)
  pnpm week1 repeat fetch  --week N       collect the answers (free; waits up to --max-wait minutes, default 90)
  pnpm week1 repeat report --week N       results.csv, summary.csv, surface_overview.csv, and the
                                          summaries copied to docs/data/repeat/week-N/ for committing
  pnpm week1 repeat status --week N       tasks per engine and status

The audit timing test (section 4.3):
  pnpm week1 timing plan     --run N                      the 300 priority tasks and their cost; no API call
  pnpm week1 timing run      --run N --pingback-host URL  check the receiver, post, watch, report
  pnpm week1 timing watch    --run N --pingback-host URL  keep watching a run that was interrupted
  pnpm week1 timing report   --run N                      timing.csv, timing_summary.csv, timing.md, and the
                                                          summaries copied to docs/data/timing/run-N/
  pnpm week1 timing baseline                              the stored 4 Dec standard-queue times

Options: --sandbox (DataForSEO's free Sandbox, dummy answers), --yes (skip the "yes" question),
--resume (post only what a failed post left out), --poll SECONDS (repeat 60, timing 5),
--sweep SECONDS (timing 30), --max-wait MINUTES (repeat 90, timing 20).
Credentials: DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in the environment; the timing test also
needs PINGBACK_SECRET and TEST_ROUTES_TOKEN, the values set on the pingback service.`;

/** The 4-week repeat's tasks: 50 prompts x 4 engines x 3 runs, country level, en, desktop, standard queue. */
export function repeatPlan(): PlannedTask[] {
  return planTasks(repeatPrompts(), { languageCode: 'en', queue: 'standard', device: 'desktop' });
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

/** Every prompt row a repeat report can meet: the Indian prompts, then the US and UK prompts. */
const repeatPromptRows = (): PromptRow[] => [...indianPromptRows(), ...usUkPromptRows()];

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

const OPTIONS = {
  week: { type: 'string' },
  run: { type: 'string' },
  'pingback-host': { type: 'string' },
  sandbox: { type: 'boolean', default: false },
  yes: { type: 'boolean', default: false },
  resume: { type: 'boolean', default: false },
  poll: { type: 'string' },
  sweep: { type: 'string' },
  'max-wait': { type: 'string' },
  help: { type: 'boolean', default: false },
} as const;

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
    const api = () => DataForSeoApi.fromEnv(deps.env, values.sandbox, deps.fetch);
    const suffix = values.sandbox ? '-sandbox' : '';

    if (test === 'repeat') {
      const week = positiveInteger(values.week, 'week');
      const folder = new RunFolder(path.join(deps.runsDir, `repeat-week-${week}${suffix}`), secrets);
      switch (command) {
        case 'plan': {
          for (const line of planSummary(repeatPlan())) log(line);
          const prompts = repeatPrompts();
          const markets = ['IN', 'US', 'UK'].map(
            (market) => `${market} ${prompts.filter((p) => p.market === market).length} prompts`,
          );
          log(
            `Markets: ${markets.join(', ')}; country-level location codes; en; desktop; standard queue; ${RUNS_PER_CHECK} runs`,
          );
          return 0;
        }
        case 'post':
          await postPlan(
            repeatPlan(),
            { api: api(), folder, confirm: deps.confirm, log, clock: deps.clock },
            { sandbox: values.sandbox, yes: values.yes, resume: values.resume },
          );
          log(`Next: pnpm week1 repeat fetch --week ${week}${values.sandbox ? ' --sandbox' : ''}`);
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
          const report = reportFolder(folder, repeatPromptRows());
          const written = writeReport(folder, report);
          log('\nSurface overview');
          for (const line of overviewLines(report.overview)) log(line);
          if (!values.sandbox) {
            written.push(
              copyForCommit(folder, path.join(deps.docsDataDir, 'repeat', `week-${week}`), [
                'summary.csv',
                'surface_overview.csv',
              ]),
            );
          }
          const problems = completenessProblems(report.results, repeatPlan(), RUNS_PER_CHECK);
          log(
            problems.length === 0
              ? `\nComplete: every prompt has ${RUNS_PER_CHECK} of ${RUNS_PER_CHECK} runs on every engine.`
              : `\n${problems.length} prompt and engine pairs are short of ${RUNS_PER_CHECK} runs:\n${problems.map((p) => `  ${p}`).join('\n')}`,
          );
          log(`\nWrote ${written.join(', ')}`);
          return 0;
        }
        default:
          throw new UsageError(`unknown command "${command ?? ''}" for repeat`);
      }
    }

    if (test === 'timing') {
      if (command === 'baseline') {
        const stored = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'tasks.json'), 'utf8')) as TaskRecord[];
        log(storedBaseline(stored));
        return 0;
      }
      const run = positiveInteger(values.run, 'run');
      const folder = new RunFolder(path.join(deps.runsDir, `timing-run-${run}${suffix}`), secrets);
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
        default:
          throw new UsageError(`unknown command "${command ?? ''}" for timing`);
      }
    }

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
