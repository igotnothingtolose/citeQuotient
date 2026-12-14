/**
 * The priority-queue audit timing test (step 02 section 4.3, WK-01; brief risk B3). The test posts
 * 25 questions x 4 engines x 3 runs to the priority queue with the pingback URL.
 *
 * Each task is timed from submit to its pingback and to its saved answer. The test also rehearses
 * F1-08's straggler rule: at minute 6 every missing answer is re-requested in Live mode, and the
 * audit closes at minute 9 with its coverage per engine.
 *
 * Every task without an answer is reported as "not back", never as a time (SP-35).
 */
import { ENGINE_LABELS, ENGINES, isEngine, type Engine } from '@cq/core';
import type { ApiTask, DataForSeoApi } from './api';
import type { CsvRow } from './csv';
import { dollars, OK, PENDING_CODES } from './engines';
import { costUnits, tagOf, type PlannedTask } from './plan';
import type { TaskRecord } from './report';
import { answerFile, pyTimestamp, type RunFolder } from './runs';
import { mapLimit, type Clock } from './tasks';

/** The audited brand: LeadSquared, named in 54 of the 120 stored Indian CRM answers (S02-05). */
export const AUDIT_BRAND = 'LeadSquared';
/** F1-08: missing answers are re-requested in Live mode at minute 6, and the audit closes at minute 9. */
export const STRAGGLER_SECONDS = 6 * 60;
export const CLOSE_SECONDS = 9 * 60;
/** G1 and F1-19: the audit finishes inside 10 minutes. */
export const TARGET_SECONDS = 10 * 60;
/** One Live re-request, in hundredths of a cent: $0.004 on every engine. */
const LIVE_UNITS = 40;

/** Dollars as whole millionths, so costs add up exactly. */
const micro = (dollars: number | undefined) => Math.round((dollars ?? 0) * 1_000_000);

/** A task of the timing test, as saved in tasks.json: a `run_test.py` task plus its times. */
export interface TimingTask extends TaskRecord {
  /** When its task_post call was sent (ISO, this machine's clock). */
  submitted_at?: string;
  /** When the receiver got its pingback (ISO, the receiver's clock). */
  pingback_at?: string;
  /** When a sweep found it finished before any pingback had arrived (ISO, this machine's clock). */
  swept_at?: string;
  /** When its answer was fetched and saved (ISO). */
  answer_saved_at?: string;
  live_requested_at?: string;
  live_answered_at?: string;
  /** "done", or the status code and message, or "failed: ..." when the call itself failed. */
  live_status?: string;
  live_cost?: number;
  live_file?: string;
}

/** Facts about a timing run that are not per task. */
export interface TimingRun {
  /** The receiver's clock minus this machine's, measured with a test pingback before posting. */
  readonly clock_offset_seconds?: number;
}

// ---------------------------------------------------------------------------------------------
// The pingback receiver
// ---------------------------------------------------------------------------------------------

/** The URL DataForSEO calls when a task finishes; it fills in $id and $tag. */
export function pingbackUrl(host: string, token: string): string {
  const url = new URL(host);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !local) {
    throw new Error('--pingback-host must be an https:// address: the token travels in the URL.');
  }
  return `${url.origin}/dataforseo/pingback?token=${encodeURIComponent(token)}&id=$id&tag=$tag`;
}

export interface ReceivedPingback {
  readonly taskId: string;
  readonly receivedAt: string;
}

/** Lists the pingbacks the receiver got since a time. */
export type PingbackReader = (since: Date) => Promise<ReceivedPingback[]>;

/** Reads the receiver's `/debug/pingbacks` route (behind TEST_ROUTES_TOKEN, decision S02-02). */
export function receiverReader(host: string, testToken: string, fetchImpl: typeof fetch): PingbackReader {
  const origin = new URL(host).origin;
  return async (since) => {
    const response = await fetchImpl(
      `${origin}/debug/pingbacks?since=${encodeURIComponent(since.toISOString())}`,
      { headers: { 'x-test-token': testToken }, signal: AbortSignal.timeout(10_000) },
    );
    if (response.status === 404) {
      throw new Error(
        'The receiver answered 404 on /debug/pingbacks: set TEST_ROUTES_TOKEN on the pingback service, and the same value in this shell.',
      );
    }
    if (!response.ok) throw new Error(`The receiver answered HTTP ${response.status} on /debug/pingbacks.`);
    const body = (await response.json()) as {
      pingbacks?: Array<{ task_id?: unknown; received_at?: unknown }>;
    };
    return (body.pingbacks ?? []).flatMap((p) =>
      typeof p.task_id === 'string' && typeof p.received_at === 'string'
        ? [{ taskId: p.task_id, receivedAt: p.received_at }]
        : [],
    );
  };
}

/**
 * Before any money is spent: sends the receiver one pingback with the real token and a made-up
 * task id, checks that `/debug/pingbacks` lists it, and measures the receiver's clock against
 * this machine's from the round trip. The made-up id matches no DataForSEO task.
 */
export async function checkReceiver(
  host: string,
  token: string,
  read: PingbackReader,
  fetchImpl: typeof fetch,
  clock: Clock,
): Promise<TimingRun> {
  const sent = clock.now();
  const id = `preflight-${sent.getTime()}`;
  const url = pingbackUrl(host, token).replace('$id', id).replace('$tag', 'preflight');
  let status: number;
  try {
    status = (await fetchImpl(url, { signal: AbortSignal.timeout(10_000) })).status;
  } catch {
    // The error could carry the URL, and with it the token: say only where.
    throw new Error(`Could not reach the pingback receiver at ${new URL(host).origin}.`);
  }
  const answered = clock.now();
  if (status === 401) {
    throw new Error(
      "The receiver refused the token (401): PINGBACK_SECRET in this shell differs from the pingback service's.",
    );
  }
  if (status !== 200) {
    throw new Error(
      `The receiver answered HTTP ${status} to a test pingback: check its logs before posting.`,
    );
  }
  const listed = (await read(new Date(sent.getTime() - 60_000))).find((p) => p.taskId === id);
  if (!listed) {
    throw new Error(
      'The receiver accepted a test pingback but /debug/pingbacks does not list it: check the receiver before posting.',
    );
  }
  const midpoint = (sent.getTime() + answered.getTime()) / 2;
  return { clock_offset_seconds: Math.round(Date.parse(listed.receivedAt) - midpoint) / 1000 };
}

// ---------------------------------------------------------------------------------------------
// Watching a run
// ---------------------------------------------------------------------------------------------

export interface WatchOptions {
  /** Seconds between reads of the receiver (default 5). */
  readonly pollSeconds: number;
  /** Seconds between sweeps that fetch tasks with no pingback yet, in case one was lost (default 30). */
  readonly sweepSeconds: number;
  /** When to stop waiting, counted from the first submit (default 20 minutes). */
  readonly maxWaitSeconds: number;
  readonly stragglerSeconds?: number;
  readonly liveConcurrency?: number;
}

export interface WatchDeps {
  readonly api: Pick<DataForSeoApi, 'get' | 'live'>;
  readonly readPingbacks: PingbackReader;
  readonly folder: RunFolder;
  readonly log: (line: string) => void;
  readonly clock: Clock;
  /** The planned task_post bodies by tag, for the Live re-requests. */
  readonly bodies: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
}

/** A task_post body as a Live request: Live answers in the same call, so no queue and no pingback. */
export function liveBody(body: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { priority: _priority, pingback_url: _pingback, ...rest } = body;
  return rest;
}

const liveFile = (task: TimingTask, engine: Engine) =>
  answerFile(task.prompt_id, engine, task.run).replace(/\.json$/, '_live.json');

/** Missing at minute 6: no answer saved, and not finished-and-being-fetched either. */
const isMissing = (task: TimingTask) =>
  task.status !== 'done' && !(task.status === 'pending' && task.pingback_at !== undefined);

async function collect(task: TimingTask, source: 'pingback' | 'sweep', deps: WatchDeps): Promise<void> {
  if (!task.task_id || !isEngine(task.surface)) return;
  // A sweep that finds the task finished shows it was ready by the time the request went out.
  const asked = deps.clock.now();
  let answer: ApiTask;
  try {
    answer = await deps.api.get(task.surface, task.task_id);
  } catch (error) {
    deps.log(`  ! ${tagOf(task.prompt_id, task.surface, task.run)}: ${(error as Error).message}`);
    return;
  }
  const code = answer.status_code ?? 0;
  if (PENDING_CODES.has(code)) return;
  const now = deps.clock.now();
  if (source === 'sweep' && task.pingback_at === undefined) task.swept_at = asked.toISOString();
  if (code === OK) {
    const file = answerFile(task.prompt_id, task.surface, task.run);
    deps.folder.writeAnswer(file, answer);
    Object.assign(task, {
      status: 'done',
      file,
      fetched_at: pyTimestamp(now),
      answer_saved_at: now.toISOString(),
    });
  } else {
    Object.assign(task, {
      status: 'error',
      message: `${code} ${answer.status_message ?? ''}`.trim(),
      fetched_at: pyTimestamp(now),
    });
  }
}

async function reRequestLive(task: TimingTask, deps: WatchDeps): Promise<void> {
  if (!isEngine(task.surface)) return;
  const body = deps.bodies.get(tagOf(task.prompt_id, task.surface, task.run));
  if (!body) return;
  task.live_requested_at = deps.clock.now().toISOString();
  try {
    const answer = await deps.api.live(task.surface, liveBody(body));
    task.live_answered_at = deps.clock.now().toISOString();
    task.live_cost = answer.cost ?? 0;
    if (answer.status_code === OK) {
      const file = liveFile(task, task.surface);
      deps.folder.writeAnswer(file, answer);
      Object.assign(task, { live_status: 'done', live_file: file });
    } else {
      task.live_status = `${answer.status_code ?? 0} ${answer.status_message ?? ''}`.trim();
    }
  } catch (error) {
    task.live_answered_at = deps.clock.now().toISOString();
    task.live_status = `failed: ${(error as Error).message}`;
  }
}

/** "4:05" from 245 seconds. */
export function clockText(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'not back';
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function progress(tasks: readonly TimingTask[]): string {
  const count = (test: (t: TimingTask) => boolean) => tasks.filter(test).length;
  const live = count((t) => t.live_requested_at !== undefined);
  return [
    `answers ${count((t) => t.status === 'done')}/${tasks.length}`,
    `pingbacks ${count((t) => t.pingback_at !== undefined)}`,
    `waiting ${count((t) => t.status === 'pending')}`,
    `errors ${count((t) => t.status === 'error' || t.status === 'post_error')}`,
    ...(live > 0 ? [`live ${count((t) => t.live_status === 'done')}/${live}`] : []),
  ].join('  ');
}

/**
 * Watches a posted run until every task has its answer or an error, and any Live re-requests
 * have answered, or until the maximum wait. Each round reads the receiver's pingbacks and fetches
 * the tasks they name. Every `sweepSeconds` it fetches the tasks with no pingback yet, in case a
 * pingback was lost. tasks.json is saved after every round, so an interrupted watch can resume.
 */
export async function watchTiming(deps: WatchDeps, options: WatchOptions): Promise<TimingTask[]> {
  const { folder, log, clock } = deps;
  const tasks = folder.loadTasks() as TimingTask[];
  const submitted = tasks.flatMap((t) => (t.submitted_at ? [Date.parse(t.submitted_at)] : []));
  if (submitted.length === 0) throw new Error(`No posted tasks in ${folder.tasksPath}. Post first.`);
  const start = Math.min(...submitted);
  const byId = new Map(tasks.flatMap((t) => (t.task_id ? [[t.task_id, t] as const] : [])));
  const straggler = options.stragglerSeconds ?? STRAGGLER_SECONDS;
  // A resumed watch never sends a second round of Live requests.
  let drill: Promise<void> | undefined;
  let drillDone = tasks.some((t) => t.live_requested_at !== undefined);
  // The sweep runs in the background, so a long sweep never holds up the fetches pingbacks call for.
  let sweep: Promise<void> | undefined;
  let lastSweep = 0;
  let last = '';
  const fetching = new Set<TimingTask>();
  const fetchAll = (list: readonly TimingTask[], source: 'pingback' | 'sweep') => {
    const fresh = list.filter((task) => !fetching.has(task));
    for (const task of fresh) fetching.add(task);
    return mapLimit(fresh, 8, (task) => collect(task, source, deps).finally(() => fetching.delete(task)));
  };

  for (;;) {
    const elapsed = (clock.now().getTime() - start) / 1000;
    try {
      for (const pingback of await deps.readPingbacks(new Date(start - 60_000))) {
        const task = byId.get(pingback.taskId);
        if (task && task.pingback_at === undefined) task.pingback_at = pingback.receivedAt;
      }
    } catch (error) {
      log(`  ! pingbacks: ${(error as Error).message}`);
    }
    await fetchAll(
      tasks.filter((t) => t.status === 'pending' && t.pingback_at !== undefined),
      'pingback',
    );
    if (!sweep && elapsed - lastSweep >= options.sweepSeconds) {
      lastSweep = elapsed;
      sweep = fetchAll(
        tasks.filter((t) => t.status === 'pending' && t.pingback_at === undefined),
        'sweep',
      ).then(() => {
        sweep = undefined;
      });
    }
    if (!drill && !drillDone && elapsed >= straggler) {
      const missing = tasks.filter(isMissing);
      log(
        `[${clockText(elapsed)}] Straggler rule: ${missing.length === 0 ? 'no answer is missing' : `re-requesting ${missing.length} missing answers in Live mode`}`,
      );
      drill = mapLimit(missing, options.liveConcurrency ?? 10, (task) => reRequestLive(task, deps)).then(
        () => {
          drillDone = true;
        },
      );
    }
    folder.saveTasks(tasks);
    const line = progress(tasks);
    if (line !== last) log(`[${clockText(elapsed)}] ${line}`);
    last = line;

    const settled = tasks.every((t) => t.status !== 'pending');
    if (settled && (drill === undefined || drillDone)) break;
    if (elapsed >= options.maxWaitSeconds) {
      log(
        `Stopped at ${clockText(elapsed)}: ${tasks.filter((t) => t.status === 'pending').length} answers not back.`,
      );
      break;
    }
    await clock.sleep(options.pollSeconds * 1000);
  }
  await Promise.all([drill, sweep]);
  folder.saveTasks(tasks);
  return tasks;
}

// ---------------------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------------------

/** The nearest-rank percentile: the value at rank ceil(p/100 x n) of the sorted values. */
export function nearestRank(values: readonly number[], percentile: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((percentile / 100) * sorted.length)) - 1];
}

/** One task's times in seconds from its submit; Infinity when it never came. */
export interface TaskTimes {
  readonly engine: Engine;
  readonly answered: boolean;
  /** Submit to ready: the pingback (corrected to this machine's clock), or the sweep that found it first. */
  readonly ready: number;
  readonly readySource: 'pingback' | 'sweep' | undefined;
  /** Submit to answer saved. */
  readonly saved: number;
  /** Request to answer, for an answered Live re-request. */
  readonly live: number | undefined;
  readonly liveRequested: boolean;
  /** Submit to answer in hand under F1-08: the queue's answer, or the Live answer requested at minute 6. */
  readonly underRule: number;
  /** Dollars charged: the task_post cost and any Live cost. */
  readonly cost: number;
}

export function taskTimes(task: TimingTask, run: TimingRun, straggler = STRAGGLER_SECONDS): TaskTimes {
  const engine = task.surface as Engine;
  const since = (iso: string | undefined, shift = 0) =>
    iso && task.submitted_at ? (Date.parse(iso) - shift - Date.parse(task.submitted_at)) / 1000 : Infinity;
  const answered = task.status === 'done';
  const byPingback = since(task.pingback_at, (run.clock_offset_seconds ?? 0) * 1000);
  const bySweep = since(task.swept_at);
  const ready = answered ? Math.min(byPingback, bySweep, since(task.answer_saved_at)) : Infinity;
  const saved = answered ? since(task.answer_saved_at) : Infinity;
  const live =
    task.live_status === 'done' && task.live_requested_at && task.live_answered_at
      ? (Date.parse(task.live_answered_at) - Date.parse(task.live_requested_at)) / 1000
      : undefined;
  const liveRequested = task.live_requested_at !== undefined;
  const underRule =
    saved <= straggler || !liveRequested
      ? saved
      : Math.min(saved, live === undefined ? Infinity : straggler + live);
  return {
    engine,
    answered,
    ready,
    readySource: !answered ? undefined : byPingback <= bySweep ? 'pingback' : 'sweep',
    saved,
    live,
    liveRequested,
    underRule,
    cost: (micro(task.cost) + micro(task.live_cost)) / 1_000_000,
  };
}

export const TIMING_FIELDS = [
  'prompt_id',
  'surface',
  'run',
  'task_id',
  'status',
  'submitted_at',
  'pingback_at',
  'swept_at',
  'answer_saved_at',
  'ready_seconds',
  'ready_source',
  'saved_seconds',
  'live_requested_at',
  'live_status',
  'live_seconds',
  'under_rule_seconds',
  'cost',
  'message',
] as const;

const secondsText = (value: number | undefined) =>
  value === undefined ? '' : Number.isFinite(value) ? value.toFixed(1) : 'not back';

/** One row per task: every time the test measured, for timing.csv. No answer text. */
export function timingRows(tasks: readonly TimingTask[], run: TimingRun): CsvRow[] {
  return tasks.map((task) => {
    const times = taskTimes(task, run);
    return {
      ...Object.fromEntries(
        TIMING_FIELDS.map((field) => [field, task[field] as string | number | undefined]),
      ),
      ready_seconds: secondsText(times.ready),
      ready_source: times.readySource ?? '',
      saved_seconds: secondsText(times.saved),
      live_seconds: secondsText(times.live),
      under_rule_seconds: secondsText(times.underRule),
      cost: times.cost,
    };
  });
}

export const TIMING_SUMMARY_FIELDS = [
  'engine',
  'tasks',
  'answers',
  'pingbacks',
  'found_by_sweep',
  'errors',
  'not_back',
  'ready_median_seconds',
  'ready_p90_seconds',
  'ready_longest_seconds',
  'back_by_minute_6',
  'back_by_minute_9',
  'saved_median_seconds',
  'saved_p90_seconds',
  'saved_longest_seconds',
  'live_requests',
  'live_answers',
  'live_median_seconds',
  'live_longest_seconds',
  'coverage_at_minute_9_under_rule',
  'last_answer_under_rule_seconds',
  'cost_usd',
] as const;

export interface TimingSummary {
  readonly engine: Engine | 'all';
  readonly tasks: number;
  readonly answers: number;
  readonly pingbacks: number;
  readonly foundBySweep: number;
  readonly errors: number;
  readonly notBack: number;
  readonly ready: { readonly median?: number; readonly p90?: number; readonly longest?: number };
  readonly backBy6: number;
  readonly backBy9: number;
  readonly saved: { readonly median?: number; readonly p90?: number; readonly longest?: number };
  readonly liveRequests: number;
  readonly liveAnswers: number;
  readonly live: { readonly median?: number; readonly longest?: number };
  readonly coverageAt9: number;
  readonly lastUnderRule?: number;
  readonly cost: number;
}

const stats = (values: readonly number[]) => ({
  median: nearestRank(values, 50),
  p90: nearestRank(values, 90),
  longest: nearestRank(values, 100),
});

/**
 * Per engine, then for all engines: the step file's figures (median, 90th percentile and longest
 * time to ready, share back by minutes 6 and 9) and F1-08's projection. `planned` is every task
 * the plan posts, so a task with no record at all counts as not back.
 */
export function timingSummary(
  tasks: readonly TimingTask[],
  planned: readonly PlannedTask[],
  run: TimingRun,
): TimingSummary[] {
  const byTag = new Map(tasks.map((t) => [tagOf(t.prompt_id, t.surface as Engine, t.run), t]));
  const all = planned.map((p) => {
    const task = byTag.get(tagOf(p.promptId, p.engine, p.run));
    return {
      task,
      times: task ? taskTimes(task, run) : undefined,
      engine: p.engine,
    };
  });
  const summarise = (engine: Engine | 'all'): TimingSummary => {
    const own = all.filter((entry) => engine === 'all' || entry.engine === engine);
    const times = own.map((entry) => entry.times);
    const value = (pick: (t: TaskTimes) => number) => times.map((t) => (t ? pick(t) : Infinity));
    const lives = times.flatMap((t) => (t?.live === undefined ? [] : [t.live]));
    const underRule = value((t) => t.underRule);
    return {
      engine,
      tasks: own.length,
      answers: times.filter((t) => t?.answered).length,
      pingbacks: own.filter((entry) => entry.task?.pingback_at !== undefined).length,
      foundBySweep: times.filter((t) => t?.readySource === 'sweep').length,
      errors: own.filter((entry) => entry.task?.status === 'error' || entry.task?.status === 'post_error')
        .length,
      notBack: own.filter((entry) => !entry.task || entry.task.status === 'pending').length,
      ready: stats(value((t) => t.ready)),
      backBy6: value((t) => t.ready).filter((s) => s <= STRAGGLER_SECONDS).length,
      backBy9: value((t) => t.ready).filter((s) => s <= CLOSE_SECONDS).length,
      saved: stats(value((t) => t.saved)),
      liveRequests: times.filter((t) => t?.liveRequested).length,
      liveAnswers: lives.length,
      live: { median: nearestRank(lives, 50), longest: nearestRank(lives, 100) },
      coverageAt9: underRule.filter((s) => s <= CLOSE_SECONDS).length,
      lastUnderRule: nearestRank(underRule, 100),
      cost: own.reduce((sum, entry) => sum + micro(entry.times?.cost), 0) / 1_000_000,
    };
  };
  return [...ENGINES.map(summarise), summarise('all')];
}

const share = (count: number, total: number) =>
  total === 0 ? '' : `${count}/${total} (${Math.round((100 * count) / total)}%)`;

export function summaryRows(summary: readonly TimingSummary[]): CsvRow[] {
  return summary.map((s) => ({
    engine: s.engine,
    tasks: s.tasks,
    answers: s.answers,
    pingbacks: s.pingbacks,
    found_by_sweep: s.foundBySweep,
    errors: s.errors,
    not_back: s.notBack,
    ready_median_seconds: secondsText(s.ready.median),
    ready_p90_seconds: secondsText(s.ready.p90),
    ready_longest_seconds: secondsText(s.ready.longest),
    back_by_minute_6: `${s.backBy6}/${s.tasks}`,
    back_by_minute_9: `${s.backBy9}/${s.tasks}`,
    saved_median_seconds: secondsText(s.saved.median),
    saved_p90_seconds: secondsText(s.saved.p90),
    saved_longest_seconds: secondsText(s.saved.longest),
    live_requests: s.liveRequests,
    live_answers: s.liveAnswers,
    live_median_seconds: secondsText(s.live.median),
    live_longest_seconds: secondsText(s.live.longest),
    coverage_at_minute_9_under_rule: `${s.coverageAt9}/${s.tasks}`,
    last_answer_under_rule_seconds: secondsText(s.lastUnderRule),
    cost_usd: s.cost.toFixed(4),
  }));
}

const label = (engine: Engine | 'all') => (engine === 'all' ? 'All engines' : ENGINE_LABELS[engine]);
const minutes = (value: number | undefined) => (value === undefined ? '' : clockText(value));

/** The run's tables in Markdown, for docs/data/week1-report.md. Times are m:ss from submit. */
export function timingMarkdown(
  title: string,
  summary: readonly TimingSummary[],
  run: TimingRun,
  planned: readonly PlannedTask[],
): string {
  const all = summary.find((s) => s.engine === 'all');
  const lines = [
    `### ${title}`,
    '',
    `${planned.length} tasks on the priority queue with pingbacks. Times are minutes:seconds from submit; "not back" means no answer by the end of the wait.`,
    run.clock_offset_seconds === undefined
      ? 'The receiver clock was not measured, so pingback times are uncorrected.'
      : `The receiver clock was ${Math.abs(run.clock_offset_seconds).toFixed(1)} s ${run.clock_offset_seconds >= 0 ? 'ahead of' : 'behind'} the posting machine; pingback times are corrected for it.`,
    '',
    '| Engine | Answers | Median | 90th percentile | Longest | By minute 6 | By minute 9 | Pingbacks | Found by sweep |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...summary.map(
      (s) =>
        `| ${label(s.engine)} | ${s.answers}/${s.tasks} | ${minutes(s.ready.median)} | ${minutes(s.ready.p90)} | ${minutes(s.ready.longest)} | ${share(s.backBy6, s.tasks)} | ${share(s.backBy9, s.tasks)} | ${s.pingbacks} | ${s.foundBySweep} |`,
    ),
    '',
    'Under the straggler rule (F1-08: Live re-request at minute 6, close at minute 9):',
    '',
    '| Engine | Live re-requests | Live median | Live longest | Coverage at minute 9 | Last answer | Cost |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...summary.map(
      (s) =>
        `| ${label(s.engine)} | ${s.liveRequests === 0 ? 'none needed' : `${s.liveAnswers}/${s.liveRequests} answered`} | ${minutes(s.live.median)} | ${minutes(s.live.longest)} | ${share(s.coverageAt9, s.tasks)} | ${minutes(s.lastUnderRule)} | $${s.cost.toFixed(4)} |`,
    ),
    '',
  ];
  if (all) {
    const last = all.lastUnderRule ?? Infinity;
    lines.push(
      last <= CLOSE_SECONDS
        ? `Projected audit: all ${all.tasks} answers in hand by ${clockText(last)}, inside the ${TARGET_SECONDS / 60}-minute target (G1).`
        : `Projected audit: closes at minute ${CLOSE_SECONDS / 60} with ${all.coverageAt9} of ${all.tasks} answers (${summary
            .filter((s) => s.engine !== 'all')
            .map((s) => `${label(s.engine)} ${s.coverageAt9}/${s.tasks}`)
            .join(', ')}).`,
      '',
      `Cost: $${all.cost.toFixed(4)} charged (${all.liveRequests} Live re-requests). Planned: ${dollars(costUnits(planned))} for the priority tasks, plus ${dollars(LIVE_UNITS)} a Live re-request. Compare with the DataForSEO dashboard's task log (testing instruction 3).`,
      '',
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// The stored 4 Dec run, for comparison
// ---------------------------------------------------------------------------------------------

/** "2026-12-04 17:53:52 UTC" as milliseconds. */
const pyTime = (text: string | undefined) =>
  text ? Date.parse(`${text.replace(' UTC', 'Z').replace(' ', 'T')}`) : NaN;

/**
 * The stored 4 Dec run on the standard queue: from task_post to the fetch round that collected
 * each answer. `run_test.py fetch` polled every 60 seconds, so these are upper bounds on the time
 * to ready.
 */
export function storedBaseline(tasks: readonly TaskRecord[]): string {
  const rows = ENGINES.map((engine) => {
    const own = tasks.filter((t) => t.surface === engine);
    const seconds = own.map((t) =>
      t.status === 'done' ? (pyTime(t.fetched_at) - pyTime(t.posted_at)) / 1000 : Infinity,
    );
    const s = stats(seconds);
    return `| ${ENGINE_LABELS[engine]} | ${seconds.filter(Number.isFinite).length}/${own.length} | ${minutes(s.median)} | ${minutes(s.p90)} | ${minutes(s.longest)} | ${share(seconds.filter((x) => x <= STRAGGLER_SECONDS).length, own.length)} | ${share(seconds.filter((x) => x <= CLOSE_SECONDS).length, own.length)} |`;
  });
  return [
    '### Baseline: the stored 4 Dec 2026 run, standard queue',
    '',
    '360 tasks on the standard queue, collected by `run_test.py fetch` polling every 60 seconds. Times are minutes:seconds from task_post to the fetch that collected the answer, so they are upper bounds on the time to ready.',
    '',
    '| Engine | Answers | Median | 90th percentile | Longest | By minute 6 | By minute 9 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}
