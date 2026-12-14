import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { repeatPlan, timingPlan } from '../src/commands';
import { RunFolder } from '../src/runs';
import { collectAnswers, mapLimit, postPlan } from '../src/tasks';
import { fakeClock, FakeDataForSeo, tempDir } from './fakes';

const FAKE_TOKEN = 'fakefakefakefake';

function setup(options: { balance?: number; answer?: boolean } = {}) {
  const api = new FakeDataForSeo();
  if (options.balance !== undefined) api.balanceValue = options.balance;
  const folder = new RunFolder(path.join(tempDir(), 'repeat-week-1'), [FAKE_TOKEN]);
  const lines: string[] = [];
  const confirm = vi.fn(() => Promise.resolve(options.answer ?? true));
  const clock = fakeClock();
  return {
    api,
    folder,
    lines,
    confirm,
    clock,
    deps: { api, folder, confirm, log: (l: string) => lines.push(l), clock },
  };
}

const post = { sandbox: false, yes: false, resume: false };

describe('postPlan', () => {
  it('shows the count, cost and balance, asks for yes, then posts in calls of up to 100', async () => {
    const { api, folder, lines, confirm, deps } = setup();
    const tasks = await postPlan(repeatPlan(), deps, post);
    expect(lines[0]).toBe(
      '600 tasks: 50 prompts; chatgpt 150, gemini 150, ai_overview 150, ai_mode 150; 8 task_post calls',
    );
    expect(lines[1]).toBe('Estimated cost: $0.72');
    expect(lines[2]).toBe('Current balance: $50.00');
    expect(confirm).toHaveBeenCalledWith('Type yes to post these 600 tasks: ');
    expect(api.posted.map((call) => call.bodies.length)).toEqual([100, 50, 100, 50, 100, 50, 100, 50]);
    expect(tasks).toHaveLength(600);
    expect(tasks[0]).toMatchObject({
      task_id: 'task-1',
      prompt_id: 'A01',
      surface: 'chatgpt',
      run: 1,
      status: 'pending',
      cost: 0.0012,
      posted_at: '2026-12-14 09:00:00 UTC',
      queue: 'standard',
      submitted_at: '2026-12-14T09:00:00.000Z',
    });
    expect(folder.loadTasks()).toHaveLength(600);
  });

  it('posts nothing when the founder does not type yes', async () => {
    const { api, deps } = setup({ answer: false });
    await expect(postPlan(repeatPlan(), deps, post)).rejects.toThrow('Cancelled. Nothing was posted.');
    expect(api.posted).toEqual([]);
  });

  it('posts nothing when the balance is below the estimate', async () => {
    const { api, confirm, deps } = setup({ balance: 0.5 });
    await expect(postPlan(repeatPlan(), deps, post)).rejects.toThrow(
      /balance is lower than the estimated cost/,
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(api.posted).toEqual([]);
  });

  it('says when the balance is unknown, and still asks before posting', async () => {
    const { api, lines, confirm, deps } = setup();
    api.balanceValue = undefined;
    await postPlan(repeatPlan(), deps, post);
    expect(lines[2]).toMatch(/^Current balance: unknown/);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('keeps what was posted when a call fails, and says how many --resume will post', async () => {
    const { api, folder, deps } = setup();
    const realPost = api.post.bind(api);
    let calls = 0;
    api.post = (engine, bodies) =>
      ++calls === 3 ? Promise.reject(new Error('No answer from DataForSEO.')) : realPost(engine, bodies);
    await expect(postPlan(repeatPlan(), deps, post)).rejects.toThrow(
      'No answer from DataForSEO. 150 of 600 tasks were posted and saved in tasks.json. Check the tasks list in the DataForSEO dashboard, then run post with --resume to post the other 450.',
    );
    expect(folder.loadTasks()).toHaveLength(150);

    api.post = realPost;
    await postPlan(repeatPlan(), deps, { ...post, resume: true });
    expect(api.posted.slice(2).map((call) => call.bodies.length)).toEqual([100, 50, 100, 50, 100, 50]);
    expect(folder.loadTasks()).toHaveLength(600);
  });

  it('sends every call at once when asked, keeping the calls that worked if one fails', async () => {
    const { api, folder, deps } = setup();
    const realPost = api.post.bind(api);
    const started: string[] = [];
    api.post = (engine, bodies) => {
      started.push(engine);
      return engine === 'gemini'
        ? Promise.reject(new Error('No answer from DataForSEO.'))
        : realPost(engine, bodies);
    };
    const plan = timingPlan();
    await expect(postPlan(plan, deps, { ...post, parallel: true })).rejects.toThrow(
      'No answer from DataForSEO. 225 of 300 tasks were posted and saved in tasks.json.',
    );
    expect(started).toEqual(['chatgpt', 'gemini', 'ai_overview', 'ai_mode']);
    const saved = folder.loadTasks();
    expect(saved).toHaveLength(225);
    expect(saved.some((t) => t.surface === 'gemini')).toBe(false);
    // All calls left at the same moment, so every task has the same submit time.
    expect(new Set(saved.map((t) => t.submitted_at))).toEqual(new Set(['2026-12-14T09:00:00.000Z']));
  });

  it('skips the question with --yes, and for the free Sandbox', async () => {
    const first = setup();
    await postPlan(repeatPlan(), first.deps, { ...post, yes: true });
    expect(first.confirm).not.toHaveBeenCalled();
    const sandbox = setup({ balance: 0 });
    await postPlan(repeatPlan(), sandbox.deps, { ...post, sandbox: true });
    expect(sandbox.confirm).not.toHaveBeenCalled();
    expect(sandbox.api.posted).toHaveLength(8);
  });

  it('refuses to post twice into one run, and with --resume posts only what is missing', async () => {
    const { api, deps } = setup();
    api.refuse.set('A01|chatgpt|1', 40205);
    const first = await postPlan(repeatPlan(), deps, post);
    expect(first.filter((t) => t.status === 'post_error')).toMatchObject([
      { prompt_id: 'A01', surface: 'chatgpt', run: 1, message: 'Refused.' },
    ]);
    await expect(postPlan(repeatPlan(), deps, post)).rejects.toThrow(/already has 600 tasks/);

    api.refuse.clear();
    const resumed = await postPlan(repeatPlan(), deps, { ...post, resume: true });
    expect(api.posted.at(-1)?.bodies.map((body) => body.tag)).toEqual(['A01|chatgpt|1']);
    expect(resumed).toHaveLength(600);
    expect(resumed.filter((t) => t.status === 'pending')).toHaveLength(600);
  });
});

describe('collectAnswers', () => {
  it('collects finished tasks, records failures, keeps waiting on the rest, and redacts the token', async () => {
    const { api, folder, lines, clock, deps } = setup();
    await postPlan(repeatPlan().slice(0, 3), deps, { ...post, yes: true });
    api.script.set('task-2', [40602, 20000]);
    api.script.set('task-3', [40501]);
    const tasks = await collectAnswers(
      { api, folder, log: deps.log, clock },
      { pollSeconds: 60, maxWaitMinutes: 90 },
    );

    expect(tasks.map((t) => [t.task_id, t.status])).toEqual([
      ['task-1', 'done'],
      ['task-2', 'done'],
      ['task-3', 'error'],
    ]);
    expect(tasks[0]).toMatchObject({ file: 'A01_chatgpt_r1.json', fetched_at: '2026-12-14 09:00:00 UTC' });
    expect(tasks[1]).toMatchObject({ file: 'A01_chatgpt_r2.json', fetched_at: '2026-12-14 09:01:00 UTC' });
    expect(tasks[2]).toMatchObject({ message: '40501 status 40501' });
    expect(api.fetched).toEqual(['task-1', 'task-2', 'task-3', 'task-2']);
    expect(lines.at(-1)).toBe('All tasks collected or failed. Next: report.');

    const saved = readFileSync(path.join(folder.rawDir, 'A01_chatgpt_r1.json'), 'utf8');
    expect(saved).toContain('token=REDACTED');
    expect(saved).not.toContain(FAKE_TOKEN);
  });

  it('stops when the wait runs out, leaving the rest pending for a later fetch', async () => {
    const { api, folder, lines, clock, deps } = setup();
    await postPlan(repeatPlan().slice(0, 1), deps, { ...post, yes: true });
    api.script.set('task-1', [40601]);
    const tasks = await collectAnswers(
      { api, folder, log: deps.log, clock },
      { pollSeconds: 60, maxWaitMinutes: 2 },
    );
    expect(tasks[0]?.status).toBe('pending');
    expect(lines.at(-1)).toMatch(/Stopped waiting/);
    expect(api.fetched.length).toBe(4);
  });

  it('runs at most the given number of calls at once', async () => {
    let running = 0;
    let peak = 0;
    await mapLimit([...Array(20).keys()], 8, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
    });
    expect(peak).toBe(8);
  });
});
