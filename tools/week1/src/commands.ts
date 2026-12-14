/**
 * `pnpm week1 <test> <command>`: the step 02 commands. Everything outside the process (the
 * network, the clock, the terminal, the folders) is passed in, so tests run every command with
 * fakes and never reach DataForSEO.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RUNS_PER_CHECK } from '@cq/core';
import { ApiError, DataForSeoApi } from './api';
import { toCsv } from './csv';
import { brandRows, indianPromptRows, repeatPrompts, usUkPromptRows } from './inputs';
import { planTasks, type PlannedTask } from './plan';
import {
  buildReport,
  completenessProblems,
  overviewLines,
  OVERVIEW_FIELDS,
  RESULT_FIELDS,
  SUMMARY_FIELDS,
  type PromptRow,
  type Report,
} from './report';
import { RunFolder } from './runs';
import { collectAnswers, planSummary, postPlan, statusLines, type Clock } from './tasks';

export interface CliDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: typeof fetch;
  readonly log: (line: string) => void;
  readonly confirm: (question: string) => Promise<boolean>;
  readonly clock: Clock;
  /** Where run folders go: tools/week1/runs, which git ignores. */
  readonly runsDir: string;
  /** Where the committed weekly summaries go: docs/data. */
  readonly docsDataDir: string;
}

export const USAGE = `Step 02 week-1 data validation (docs/roadmap/step-02-week1-data-validation.md).
Only post commands spend DataForSEO credit; each shows the count, cost and balance and asks for "yes".

  pnpm week1 repeat plan   --week N       the week's 600 tasks and their cost; no API call
  pnpm week1 repeat post   --week N       post them (standard queue)
  pnpm week1 repeat fetch  --week N       collect the answers (free; waits up to --max-wait minutes)
  pnpm week1 repeat report --week N       results.csv, summary.csv, surface_overview.csv, and the
                                          summaries copied to docs/data/repeat/week-N/ for committing
  pnpm week1 repeat status --week N       tasks per engine and status

Options: --sandbox (DataForSEO's free Sandbox, dummy answers), --yes (skip the "yes" question),
--resume (post only what a failed post left out), --poll SECONDS (default 60), --max-wait MINUTES (default 90).
Credentials: DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in the environment.`;

/** The 4-week repeat's tasks: 50 prompts x 4 engines x 3 runs, country level, en, desktop, standard queue. */
export function repeatPlan(): PlannedTask[] {
  return planTasks(repeatPrompts(), { languageCode: 'en', queue: 'standard', device: 'desktop' });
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

const OPTIONS = {
  week: { type: 'string' },
  sandbox: { type: 'boolean', default: false },
  yes: { type: 'boolean', default: false },
  resume: { type: 'boolean', default: false },
  poll: { type: 'string', default: '60' },
  'max-wait': { type: 'string', default: '90' },
  help: { type: 'boolean', default: false },
} as const;

function positiveInteger(value: string | undefined, name: string): number {
  if (value === undefined || !/^[1-9]\d*$/.test(value))
    throw new UsageError(`--${name} must be a whole number of 1 or more`);
  return Number(value);
}

class UsageError extends Error {}

/** Values a run folder never stores: the DataForSEO password and the pingback token, if set. */
const runSecrets = (env: NodeJS.ProcessEnv): string[] =>
  [env.DATAFORSEO_PASSWORD, env.PINGBACK_SECRET].flatMap((value) => (value?.trim() ? [value.trim()] : []));

/** Runs one command; returns the process exit code. */
export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  const { log } = deps;
  try {
    const { values, positionals } = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true });
    const [test, command] = positionals;
    if (values.help || !test) {
      log(USAGE);
      return values.help ? 0 : 1;
    }
    if (test !== 'repeat') throw new UsageError(`unknown test "${test}"`);

    const week = positiveInteger(values.week, 'week');
    const folder = new RunFolder(
      path.join(deps.runsDir, `repeat-week-${week}${values.sandbox ? '-sandbox' : ''}`),
      runSecrets(deps.env),
    );
    const api = () => DataForSeoApi.fromEnv(deps.env, values.sandbox, deps.fetch);

    switch (command) {
      case 'plan': {
        const plan = repeatPlan();
        for (const line of planSummary(plan)) log(line);
        const markets = ['IN', 'US', 'UK'].map(
          (market) =>
            `${market} ${
              new Set(
                repeatPrompts()
                  .filter((p) => p.market === market)
                  .map((p) => p.id),
              ).size
            } prompts`,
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
          {
            sandbox: values.sandbox,
            yes: values.yes,
            resume: values.resume,
          },
        );
        log(`Next: pnpm week1 repeat fetch --week ${week}${values.sandbox ? ' --sandbox' : ''}`);
        return 0;
      case 'fetch':
        await collectAnswers(
          { api: api(), folder, log, clock: deps.clock },
          {
            pollSeconds: positiveInteger(values.poll, 'poll'),
            maxWaitMinutes: positiveInteger(values['max-wait'], 'max-wait'),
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
          const target = path.join(deps.docsDataDir, 'repeat', `week-${week}`);
          mkdirSync(target, { recursive: true });
          for (const name of ['summary.csv', 'surface_overview.csv']) {
            copyFileSync(path.join(folder.dir, name), path.join(target, name));
          }
          written.push(`${target}/ (summary.csv, surface_overview.csv: commit these)`);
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
        throw new UsageError(`unknown command "${command ?? ''}" for ${test}`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      log(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    log(error instanceof ApiError || error instanceof Error ? error.message : 'failed');
    return 1;
  }
}
