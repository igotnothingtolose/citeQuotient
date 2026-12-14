import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runCli, type CliDeps } from '../src/commands';
import { FIXTURE_DIR } from '../src/inputs';
import type { TaskRecord } from '../src/report';
import { fakeClock, tempDir } from './fakes';

function cli(env: NodeJS.ProcessEnv = {}) {
  const root = tempDir();
  const lines: string[] = [];
  const fetchSpy = vi.fn(() => {
    throw new Error('no network in this test');
  });
  const deps: CliDeps = {
    env,
    fetch: fetchSpy,
    log: (line) => lines.push(line),
    confirm: () => Promise.resolve(false),
    clock: fakeClock(),
    runsDir: path.join(root, 'runs'),
    docsDataDir: path.join(root, 'docs-data'),
  };
  return { root, lines, deps, fetchSpy, run: (...args: string[]) => runCli(args, deps) };
}

describe('pnpm week1 repeat', () => {
  it('plans a week without credentials or any API call', async () => {
    const { run, lines, fetchSpy } = cli();
    expect(await run('repeat', 'plan', '--week', '1')).toBe(0);
    expect(lines).toEqual([
      '600 tasks: 50 prompts; chatgpt 150, gemini 150, ai_overview 150, ai_mode 150; 8 task_post calls',
      'Estimated cost: $0.72',
      'Markets: IN 30 prompts, US 10 prompts, UK 10 prompts; country-level location codes; en; desktop; standard queue; 3 runs',
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('will not post without credentials, and says which variables to set', async () => {
    const { run, lines, fetchSpy } = cli();
    expect(await run('repeat', 'post', '--week', '1')).toBe(1);
    expect(lines.at(-1)).toMatch(/Set DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('asks for a week, and explains unknown tests and commands', async () => {
    const { run, lines } = cli();
    expect(await run('repeat', 'plan')).toBe(2);
    expect(lines.at(-1)).toMatch(/^--week must be a whole number/);
    expect(await run('perplexity', 'plan', '--week', '1')).toBe(2);
    expect(await run('repeat', 'launch', '--week', '1')).toBe(2);
    expect(await run('--help')).toBe(0);
  });

  it('reports a collected week, copies its summaries for committing, and lists what is missing', async () => {
    const { run, lines, root } = cli();
    // A week where only A01 was collected: the stored answers stand in for a live week.
    const stored = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'tasks.json'), 'utf8')) as TaskRecord[];
    const a01 = stored.filter((t) => t.prompt_id === 'A01');
    const runDir = path.join(root, 'runs', 'repeat-week-1');
    mkdirSync(path.join(runDir, 'raw'), { recursive: true });
    writeFileSync(path.join(runDir, 'tasks.json'), JSON.stringify(a01));
    for (const task of a01)
      copyFileSync(path.join(FIXTURE_DIR, 'raw', task.file ?? ''), path.join(runDir, 'raw', task.file ?? ''));

    expect(await run('repeat', 'report', '--week', '1')).toBe(0);
    for (const name of ['results.csv', 'summary.csv', 'surface_overview.csv']) {
      expect(existsSync(path.join(runDir, name)), name).toBe(true);
    }
    const committed = path.join(root, 'docs-data', 'repeat', 'week-1');
    expect(readFileSync(path.join(committed, 'summary.csv'), 'utf8')).toBe(
      readFileSync(path.join(runDir, 'summary.csv'), 'utf8'),
    );
    expect(existsSync(path.join(committed, 'results.csv'))).toBe(false);
    expect(readFileSync(path.join(runDir, 'results.csv'), 'utf8').split('\r\n')).toHaveLength(14);
    const report = lines.join('\n');
    expect(report).toContain('chatgpt      collected 3/3');
    expect(report).toContain('196 prompt and engine pairs are short of 3 runs');
    expect(report).toContain('A02 chatgpt: 0/3 runs collected (no task recorded)');
    expect(report).not.toContain('A01 chatgpt:');
  });

  it('keeps Sandbox runs in their own folder and out of docs/data', async () => {
    const { run, root } = cli();
    const runDir = path.join(root, 'runs', 'repeat-week-1-sandbox');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      path.join(runDir, 'tasks.json'),
      JSON.stringify([
        { task_id: 'x', prompt_id: 'A01', surface: 'gemini', run: 1, status: 'error', message: '40501' },
      ]),
    );
    expect(await run('repeat', 'report', '--week', '1', '--sandbox')).toBe(0);
    expect(existsSync(path.join(runDir, 'summary.csv'))).toBe(true);
    expect(existsSync(path.join(root, 'docs-data'))).toBe(false);
  });
});
