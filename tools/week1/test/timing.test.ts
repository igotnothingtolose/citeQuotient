import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DataForSeoApi } from '../src/api';
import { runCli, timingPlan, type CliDeps } from '../src/commands';
import { auditQuestionRows } from '../src/inputs';
import { marketPrompts, planTasks, postCalls, tagOf } from '../src/plan';
import { RunFolder } from '../src/runs';
import { postPlan } from '../src/tasks';
import {
  checkReceiver,
  liveBody,
  nearestRank,
  pingbackUrl,
  receiverReader,
  taskTimes,
  timingMarkdown,
  timingSummary,
  watchTiming,
  type TimingTask,
} from '../src/timing';
import { fakeClock, fakeServices, tempDir } from './fakes';

const HOST = 'https://pingback.test';
const PINGBACK_TOKEN = 'fakefakefakefakefakefakefakefake';
const TEST_TOKEN = 'testtesttesttesttest';
const ENV = {
  DATAFORSEO_LOGIN: 'founder@example.test',
  DATAFORSEO_PASSWORD: 'not-a-real-password-123',
  PINGBACK_SECRET: PINGBACK_TOKEN,
  TEST_ROUTES_TOKEN: TEST_TOKEN,
};

describe('the audit timing plan (step 02 section 4.3)', () => {
  const url = pingbackUrl(HOST, PINGBACK_TOKEN);
  const plan = timingPlan(url);

  it('has the 25 approved questions, 5 for each intent, naming the brand only in brand questions (F1-03)', () => {
    const rows = auditQuestionRows();
    expect(rows.map((r) => r.id)).toEqual(
      Array.from({ length: 25 }, (_, i) => `Q${String(i + 1).padStart(2, '0')}`),
    );
    for (const intent of ['discovery', 'comparison', 'problem', 'price', 'brand']) {
      expect(
        rows.filter((r) => r.intent === intent),
        intent,
      ).toHaveLength(5);
    }
    const naming = rows.filter((r) => /leadsquared/i.test(r.prompt ?? '')).map((r) => r.intent);
    expect(naming).toEqual(Array(5).fill('brand'));
    for (const row of rows)
      expect(row).toMatchObject({ category: 'crm_india', language: 'en', google_location_code: '2356' });
  });

  it('is 300 priority tasks with the pingback URL: 25 questions x 4 engines x 3 runs', () => {
    expect(plan).toHaveLength(300);
    for (const task of plan) {
      expect(task.queue).toBe('priority');
      expect(task.body).toMatchObject({
        priority: 2,
        location_code: 2356,
        language_code: 'en',
        pingback_url: url,
      });
    }
    expect(new Set(plan.map((t) => t.body.tag)).size).toBe(300);
  });

  it('puts $id and $tag in the pingback URL for DataForSEO to fill in, and needs https', () => {
    expect(url).toBe(`${HOST}/dataforseo/pingback?token=${PINGBACK_TOKEN}&id=$id&tag=$tag`);
    expect(pingbackUrl('https://pingback.test/some/path', 'a b')).toBe(
      'https://pingback.test/dataforseo/pingback?token=a%20b&id=$id&tag=$tag',
    );
    expect(() => pingbackUrl('http://pingback.test', PINGBACK_TOKEN)).toThrow(/https/);
    expect(pingbackUrl('http://localhost:8080', 'x')).toMatch(/^http:\/\/localhost:8080\//);
  });

  it('posts one call per engine, 4 calls of 75, since each engine has its own task_post endpoint', () => {
    expect(postCalls(plan).map((c) => [c.engine, c.tasks.length])).toEqual([
      ['chatgpt', 75],
      ['gemini', 75],
      ['ai_overview', 75],
      ['ai_mode', 75],
    ]);
  });

  it('re-requests in Live mode with the same question and settings, without queue or pingback', () => {
    const task = plan.find((t) => t.engine === 'ai_overview');
    expect(liveBody(task?.body ?? {})).toEqual({
      keyword: 'best crm for a growing sales team in india',
      location_code: 2356,
      language_code: 'en',
      tag: 'Q01|ai_overview|1',
      load_async_ai_overview: true,
      depth: 10,
      device: 'desktop',
    });
  });
});

describe('nearestRank', () => {
  it('takes the value at rank ceil(p/100 x n)', () => {
    const values = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
    expect(nearestRank(values, 50)).toBe(5);
    expect(nearestRank(values, 90)).toBe(9);
    expect(nearestRank(values, 100)).toBe(10);
    // 75 tasks per engine: the median is the 38th, the 90th percentile the 68th.
    const seventyFive = Array.from({ length: 75 }, (_, i) => i + 1);
    expect([nearestRank(seventyFive, 50), nearestRank(seventyFive, 90)]).toEqual([38, 68]);
    expect(nearestRank([3, Infinity, 1], 90)).toBe(Infinity);
    expect(nearestRank([], 50)).toBeUndefined();
  });
});

describe('times of one task', () => {
  const at = (seconds: number) =>
    new Date(Date.parse('2026-12-14T09:00:00.000Z') + seconds * 1000).toISOString();
  const base = {
    task_id: 't',
    prompt_id: 'Q01',
    surface: 'chatgpt',
    run: 1,
    submitted_at: at(0),
    cost: 0.0024,
  };

  it('takes ready from the pingback, corrected for the receiver clock', () => {
    const task: TimingTask = { ...base, status: 'done', pingback_at: at(72), answer_saved_at: at(71) };
    // The receiver runs 2 s ahead: its 72 s is this machine's 70 s.
    expect(taskTimes(task, { clock_offset_seconds: 2 })).toMatchObject({
      answered: true,
      ready: 70,
      readySource: 'pingback',
      saved: 71,
      underRule: 71,
    });
  });

  it('takes ready from the sweep when the pingback never came', () => {
    const task: TimingTask = { ...base, status: 'done', swept_at: at(120), answer_saved_at: at(120) };
    expect(taskTimes(task, {})).toMatchObject({ ready: 120, readySource: 'sweep' });
  });

  it('projects F1-08: a late answer counts from minute 6 plus its Live latency', () => {
    const late: TimingTask = {
      ...base,
      status: 'done',
      pingback_at: at(479),
      answer_saved_at: at(480),
      live_requested_at: at(362),
      live_answered_at: at(407),
      live_status: 'done',
      live_cost: 0.004,
    };
    expect(taskTimes(late, {})).toMatchObject({ saved: 480, live: 45, underRule: 405, cost: 0.0064 });
  });

  it('reports an answer that never came as not back, even when Live failed (SP-35)', () => {
    const never: TimingTask = {
      ...base,
      status: 'pending',
      live_requested_at: at(361),
      live_answered_at: at(380),
      live_status: 'failed: No answer',
    };
    expect(taskTimes(never, {})).toMatchObject({
      answered: false,
      ready: Infinity,
      live: undefined,
      underRule: Infinity,
    });
  });
});

describe('a timing run against fake DataForSEO and a fake receiver', () => {
  const READY: Record<string, number | undefined> = {
    'Q01|chatgpt|1': 70,
    'Q01|chatgpt|2': 95, // its pingback is lost: the 30-second sweep finds it at 2:00
    'Q01|chatgpt|3': 400, // after minute 6: re-requested in Live mode
    'Q01|gemini|1': 100,
    'Q01|gemini|2': 110,
    'Q01|gemini|3': 130,
    'Q01|ai_overview|1': undefined, // never ready: re-requested in Live mode
    'Q01|ai_overview|2': 200,
    'Q01|ai_overview|3': 250,
    'Q01|ai_mode|1': 20,
    'Q01|ai_mode|2': 25,
    'Q01|ai_mode|3': 30,
  };

  async function run() {
    const clock = fakeClock();
    const services = fakeServices(clock, {
      readyAfter: (tag) => READY[tag],
      lostPingbacks: new Set(['Q01|chatgpt|2']),
      receiverAheadSeconds: 1.5,
      pingbackToken: PINGBACK_TOKEN,
      testToken: TEST_TOKEN,
    });
    const api = new DataForSeoApi({ login: 'l', password: 'p', sandbox: false, fetch: services.fetch });
    const read = receiverReader(HOST, TEST_TOKEN, services.fetch);
    const folder = new RunFolder(path.join(tempDir(), 'timing-run-1'), [PINGBACK_TOKEN]);
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const info = await checkReceiver(HOST, PINGBACK_TOKEN, read, services.fetch, clock);
    const plan = planTasks(marketPrompts(auditQuestionRows().slice(0, 1)), {
      queue: 'priority',
      device: 'desktop',
      pingbackUrl: pingbackUrl(HOST, PINGBACK_TOKEN),
    });
    await postPlan(
      plan,
      { api, folder, confirm: () => Promise.resolve(true), log, clock },
      { sandbox: false, yes: true, resume: false, parallel: true },
    );
    const tasks = await watchTiming(
      {
        api,
        readPingbacks: read,
        folder,
        log,
        clock,
        bodies: new Map(plan.map((t) => [tagOf(t.promptId, t.engine, t.run), t.body])),
      },
      { pollSeconds: 5, sweepSeconds: 30, maxWaitSeconds: 1200 },
    );
    const byTag = new Map(tasks.map((t) => [`${t.prompt_id}|${t.surface}|${t.run}`, t]));
    return { info, plan, tasks, byTag, folder, lines };
  }

  it('measures the receiver clock with a test pingback before posting', async () => {
    const { info } = await run();
    expect(info).toEqual({ clock_offset_seconds: 1.5 });
  });

  it('fetches on pingbacks, sweeps for lost ones, and re-requests the missing answers at minute 6', async () => {
    const { byTag, lines, folder } = await run();
    expect(byTag.get('Q01|chatgpt|1')).toMatchObject({
      status: 'done',
      pingback_at: '2026-12-14T09:01:11.500Z',
      answer_saved_at: '2026-12-14T09:01:10.000Z',
    });
    const swept = byTag.get('Q01|chatgpt|2');
    expect(swept).toMatchObject({ status: 'done', swept_at: '2026-12-14T09:02:00.000Z' });
    expect(swept?.pingback_at).toBeUndefined();

    const live = [...byTag.values()].filter((t) => t.live_requested_at !== undefined);
    expect(live.map((t) => `${t.surface} r${t.run}`)).toEqual(['chatgpt r3', 'ai_overview r1']);
    for (const task of live) {
      expect(task).toMatchObject({
        live_requested_at: '2026-12-14T09:06:00.000Z',
        live_status: 'done',
        live_cost: 0.004,
      });
    }
    expect(existsSync(path.join(folder.rawDir, 'Q01_ai_overview_r1_live.json'))).toBe(true);

    expect(byTag.get('Q01|ai_overview|1')?.status).toBe('pending');
    expect(lines).toContain('[6:00] Straggler rule: re-requesting 2 missing answers in Live mode');
    expect(lines.at(-1)).toBe('Stopped at 20:00: 1 answers not back.');
  });

  it('never stores the pingback token: saved answers echo the URL redacted', async () => {
    const { folder } = await run();
    const saved = readFileSync(path.join(folder.rawDir, 'Q01_chatgpt_r1.json'), 'utf8');
    expect(saved).toContain('token=REDACTED');
    expect(saved).not.toContain(PINGBACK_TOKEN);
    expect(readFileSync(folder.tasksPath, 'utf8')).not.toContain(PINGBACK_TOKEN);
  });

  // The fake Live call answers while the watch sleeps to its next poll, so each Live latency is 5 s.
  it('summarises each engine as the step file asks, and projects the straggler rule', async () => {
    const { tasks, plan, info } = await run();
    const summary = timingSummary(tasks, plan, info);
    const chatgpt = summary.find((s) => s.engine === 'chatgpt');
    // Ready at 70 s (pingback), 120 s (sweep) and 400 s: the median is the 2nd of 3, the 90th percentile the 3rd.
    expect(chatgpt).toMatchObject({
      answers: 3,
      pingbacks: 2,
      foundBySweep: 1,
      ready: { median: 120, p90: 400, longest: 400 },
      backBy6: 2,
      backBy9: 3,
      liveRequests: 1,
      liveAnswers: 1,
      live: { median: 5, longest: 5 },
      coverageAt9: 3,
      lastUnderRule: 365,
    });
    const overview = summary.find((s) => s.engine === 'ai_overview');
    expect(overview).toMatchObject({
      answers: 2,
      notBack: 1,
      ready: { median: 250, p90: Infinity, longest: Infinity },
      backBy6: 2,
      coverageAt9: 3,
    });
    const all = summary.find((s) => s.engine === 'all');
    expect(all).toMatchObject({ tasks: 12, answers: 11, coverageAt9: 12, lastUnderRule: 365, cost: 0.0368 });

    const markdown = timingMarkdown('Timing run 1', summary, info, plan);
    expect(markdown).toContain('| ChatGPT | 3/3 | 2:00 | 6:40 | 6:40 | 2/3 (67%) | 3/3 (100%) | 2 | 1 |');
    expect(markdown).toContain(
      '| AI Overviews | 2/3 | 4:10 | not back | not back | 2/3 (67%) | 2/3 (67%) | 2 | 0 |',
    );
    expect(markdown).toContain(
      'Projected audit: all 12 answers in hand by 6:05, inside the 10-minute target (G1).',
    );
    expect(markdown).toContain('The receiver clock was 1.5 s ahead of the posting machine');
  });

  it('says the audit closes at minute 9 with its coverage when answers are still missing', () => {
    const plan = planTasks(marketPrompts(auditQuestionRows().slice(0, 1)), { queue: 'priority' });
    const markdown = timingMarkdown('Timing run 1', timingSummary([], plan, {}), {}, plan);
    expect(markdown).toContain(
      'Projected audit: closes at minute 9 with 0 of 12 answers (ChatGPT 0/3, Gemini 0/3, AI Overviews 0/3, AI Mode 0/3).',
    );
    expect(markdown).toContain('The receiver clock was not measured');
  });
});

describe('checking the receiver before posting', () => {
  const clock = fakeClock();

  it('stops when the shell token differs from the receiver one, before any task is posted', async () => {
    const services = fakeServices(clock, {
      readyAfter: () => 10,
      pingbackToken: 'another-token-value',
      testToken: TEST_TOKEN,
    });
    const read = receiverReader(HOST, TEST_TOKEN, services.fetch);
    await expect(checkReceiver(HOST, PINGBACK_TOKEN, read, services.fetch, clock)).rejects.toThrow(
      /PINGBACK_SECRET in this shell differs/,
    );
  });

  it('explains a 404 from the debug route, and never puts the token in an error', async () => {
    const services = fakeServices(clock, {
      readyAfter: () => 10,
      pingbackToken: PINGBACK_TOKEN,
      testToken: 'other',
    });
    const read = receiverReader(HOST, TEST_TOKEN, services.fetch);
    await expect(read(clock.now())).rejects.toThrow(/set TEST_ROUTES_TOKEN on the pingback service/);
    const unreachable = () =>
      Promise.reject(new TypeError(`fetch failed for ${pingbackUrl(HOST, PINGBACK_TOKEN)}`));
    const error = await checkReceiver(HOST, PINGBACK_TOKEN, read, unreachable, clock).catch(
      (e: unknown) => e,
    );
    expect(String(error)).toBe('Error: Could not reach the pingback receiver at https://pingback.test.');
  });
});

describe('pnpm week1 timing', () => {
  function cli(env: NodeJS.ProcessEnv = ENV) {
    const root = tempDir();
    const lines: string[] = [];
    const clock = fakeClock();
    const services = fakeServices(clock, {
      // Every answer within 20 s to 5 min of its post, each with its pingback.
      readyAfter: (tag) => 20 + ([...tag].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 280),
      pingbackToken: PINGBACK_TOKEN,
      testToken: TEST_TOKEN,
    });
    const deps: CliDeps = {
      env,
      fetch: services.fetch,
      log: (line) => lines.push(line),
      confirm: () => Promise.resolve(true),
      clock,
      runsDir: path.join(root, 'runs'),
      docsDataDir: path.join(root, 'docs-data'),
    };
    return { root, lines, services, run: (...args: string[]) => runCli(args, deps) };
  }

  it('plans the run without credentials or any call', async () => {
    const { run, lines, services } = cli({});
    expect(await run('timing', 'plan', '--run', '1')).toBe(0);
    expect(lines).toEqual([
      '300 tasks: 25 prompts; chatgpt 75, gemini 75, ai_overview 75, ai_mode 75; 4 task_post calls',
      'Estimated cost: $0.72',
      'Questions: 25 for LeadSquared (discovery, comparison, problem, price, brand); India 2356; en; desktop; priority queue with pingbacks; 3 runs; the 4 calls sent together',
      'Straggler rule: at minute 6 each missing answer is re-requested in Live mode, $0.0040 each (at most $1.20 if every answer were missing)',
    ]);
    expect(services.calls).toEqual([]);
  });

  it('refuses to run without the receiver address or the tokens, before any call', async () => {
    const { run, lines, services } = cli({ DATAFORSEO_LOGIN: 'l', DATAFORSEO_PASSWORD: 'p' });
    expect(await run('timing', 'run', '--run', '1')).toBe(2);
    expect(lines.at(-1)).toMatch(/^--pingback-host is required/);
    expect(await run('timing', 'run', '--run', '1', '--pingback-host', HOST)).toBe(1);
    expect(lines.at(-1)).toMatch(/^Set PINGBACK_SECRET and TEST_ROUTES_TOKEN/);
    expect(services.calls).toEqual([]);
  });

  it('checks the receiver, posts the 4 calls, watches and reports, without printing a token', async () => {
    const { run, lines, services, root } = cli();
    expect(await run('timing', 'run', '--run', '1', '--pingback-host', HOST)).toBe(0);
    expect(services.calls.slice(0, 3)).toEqual([
      'GET https://pingback.test/dataforseo/pingback',
      'GET https://pingback.test/debug/pingbacks',
      'GET https://api.dataforseo.com/v3/appendix/user_data',
    ]);
    expect(services.calls.filter((c) => c.endsWith('/task_post'))).toHaveLength(4);
    expect(services.calls.some((c) => c.includes('/live/'))).toBe(false);

    const output = lines.join('\n');
    expect(output).toContain('Projected audit: all 300 answers in hand by');
    expect(output).toContain('| All engines | 300/300 |');
    for (const secret of [PINGBACK_TOKEN, TEST_TOKEN, ENV.DATAFORSEO_PASSWORD])
      expect(output).not.toContain(secret);

    const committed = path.join(root, 'docs-data', 'timing', 'run-1');
    expect(readFileSync(path.join(committed, 'timing.md'), 'utf8')).toContain(
      '### Timing run 1: LeadSquared audit, posted 2026-12-14 09:00 UTC',
    );
    expect(readFileSync(path.join(committed, 'timing_summary.csv'), 'utf8').split('\r\n')[1]).toMatch(
      /^chatgpt,75,75,75,0,0,0,/,
    );
    expect(existsSync(path.join(committed, 'timing.csv'))).toBe(false);

    // Re-running the report from the saved run gives the same figures.
    const before = readFileSync(path.join(committed, 'timing.md'), 'utf8');
    expect(await run('timing', 'report', '--run', '1')).toBe(0);
    expect(readFileSync(path.join(committed, 'timing.md'), 'utf8')).toBe(before);
  });

  it('prints the stored 4 Dec baseline: standard queue, polled every 60 s', async () => {
    const { run, lines } = cli({});
    expect(await run('timing', 'baseline')).toBe(0);
    const table = lines.join('\n');
    expect(table).toContain('| ChatGPT | 90/90 | 1:53 | 1:58 | 2:00 | 90/90 (100%) | 90/90 (100%) |');
    expect(table).toContain('| Gemini | 90/90 | 2:03 | 2:08 | 4:27 | 90/90 (100%) | 90/90 (100%) |');
    // The 21-minute AI Overview task of the readiness review (brief B3).
    expect(table).toContain('| AI Overviews | 90/90 | 2:16 | 4:27 | 21:50 | 83/90 (92%) | 83/90 (92%) |');
    expect(table).toContain('| AI Mode | 90/90 | 0:36 | 2:18 | 2:19 | 90/90 (100%) | 90/90 (100%) |');
  });
});
